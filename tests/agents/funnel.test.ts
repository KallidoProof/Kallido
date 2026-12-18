import "./isolated";
import { beforeEach, expect, it } from "vitest";
import { pool } from "../../server/db";
import { activationReport } from "../../server/activation-report";
import { traffic } from "../../server/traffic-reports";

const actions = {
  view: ["landing:trial_register", "cta", "seen", 200],
  demo: ["landing:scenario_legal", "cta", "clicked", 200],
  start: ["landing:trial_register", "cta", "clicked", 200],
  enroll: ["registration_request", "registration", "success", 201],
  save: ["record_request", "record", "success", 201],
  one: ["first_record_verified", "record", "success", 200],
  two: ["external_agent_second_record_verified", "record", "success", 200],
} as const;

async function step(who: string | null, action: keyof typeof actions, minute: number,
  source: string | null = null, segment = "human_browser", size = 1) {
  const [event, stage, outcome, status] = actions[action];
  await pool.query(`INSERT INTO conversion_events
    (visitor_key,event_type,stage,outcome,http_status,http_class,utm_source,traffic_segment,created_at)
    SELECT $1::text || n::text,$2,$3,$4,$5,'2xx',$6,$7,current_date - interval '2 days' + $8 * interval '1 minute'
    FROM generate_series(1,$9::int) n`, [who,event,stage,outcome,status,source,segment,minute,size]);
}

beforeEach(async () => {
  await pool.query("DELETE FROM conversion_events");
});

it("counts two visitors and one registration despite repeated clicks, visits and API continuation", async () => {
  for (const [who, source] of [["a", " Radio "], ["b", "RADIO"]]) {
    await step(who, "view", 1, source);
    await step(who, "start", 2);
    await step(who, "start", 3);
  }
  await step("a", "enroll", 4, "later");
  await step("a", "enroll", 5);
  await step("a", "save", 6);
  await step("a", "one", 7);
  await step("a", "two", 8, null, "api_client");
  const report = await activationReport();
  expect(report).toMatchObject({ timezone: "UTC", window_days: 30, alerts: [],
    totals: { events: 11, visitors: 2, cta_views: 2, cta_clicks: 2, registrations: 1, successful_records: 1,
      first_record_visitors: 1, repeat_record_visitors: 1 },
    last_7_complete_days: { registrations: 2, successful_records: 1 } });
  expect(report.rows).toContainEqual(expect.objectContaining({ stage: "cta", outcome: "clicked", events: 4, visitors: 2 }));
  const review = report.activation_review;
  expect(review.overall.cohort_transitions.map(item => item.conversion_rate)).toEqual([null,50,100,100]);
  const stages = (segment: string) => Object.fromEntries(review.by_traffic_segment
    .find(row => row.traffic_segment === segment)!.stages.map(row => [row.stage, row.visitors]));
  expect(stages("human_browser")).toMatchObject({ first_record: 1, second_record: 0 });
  expect(stages("api_client")).toMatchObject({ first_record: 0, second_record: 1 });
  expect(review.by_utm_source).toMatchObject([{ campaign_source: "radio", entry_visitors: 2, recommendation_eligible: false }]);
  expect(review.by_utm_source[0].original_sources.sort()).toEqual([" Radio ", "RADIO"]);
  expect(review.by_utm_source[0].cohort_transitions[3].converted_visitors).toBe(1);
  expect(review.recommendation).toMatchObject({ status: "low_confidence", hypothesis: null });
});

it("excludes reversed, expired and anonymous journeys from ordered conversions", async () => {
  await step("past", "start", -45000);
  await step("past", "enroll", -12000);
  await step("back", "enroll", -12001);
  await step("back", "start", 5);
  await step(null, "start", 6);
  await step(null, "save", 7, null, "api_client");
  await step("api", "one", 8, null, "api_client", 14);
  await pool.query("UPDATE conversion_events SET ip_hash=md5('shared') WHERE visitor_key IS NULL");
  const report = await activationReport();
  expect(report.totals).toMatchObject({ visitors: 16, unlinked_events: 2, unlinked_api_events: 1, events: 19 });
  expect(report.alerts.map(item => item.condition).sort()).toEqual(["no_registration_7d"]);
  const review = report.activation_review;
  expect(review.overall.cohort_transitions[1]).toMatchObject({ converted_visitors: 0, conversion_rate: 0 });
  expect(review.largest_segment_drop_off).toBeNull();
  expect(review.recommendation.hypothesis).toBeNull();
  expect(review.by_traffic_segment.find(row => row.traffic_segment === "api_client")?.largest_drop_off).toBeNull();
});

it("ranks qualifying losses by exact rate then count, ignoring small later steps and campaigns", async () => {
  for (const [segment, who, count] of [["human_browser","news",40], ["declared_agent","paper",20]] as const) {
    await step(who, "demo", 1, who, segment, count);
    await step(who, "start", 2, who, segment, count / 2);
    await step(who, "enroll", 3, who, segment, count / 2);
    await step(who, "one", 4, who, segment, count / 2);
    await step(who, "two", 5, who, segment, count / 2);
  }
  const tie = (await activationReport()).activation_review;
  expect(tie.largest_segment_drop_off).toMatchObject({ traffic_segment: "human_browser",
    largest_drop_off: { lost_visitors: 20, drop_off_rate: 50 } });
  expect(tie.largest_campaign_drop_off?.campaign_source).toBe("news");
  await step("small", "start", 1, "tiny", "declared_agent", 2);
  await step("extra", "demo", 1, "paper", "declared_agent", 2001);
  await step("extra", "start", 2, "paper", "declared_agent", 1000);
  await step("extra", "enroll", 3, "paper", "declared_agent", 1000);
  await step("extra", "one", 4, "paper", "declared_agent", 1000);
  await step("extra", "two", 5, "paper", "declared_agent", 1000);
  const review = (await activationReport()).activation_review;
  expect(review.largest_segment_drop_off?.traffic_segment).toBe("declared_agent");
  expect(review.largest_campaign_drop_off).toMatchObject({ campaign_source: "paper",
    largest_drop_off: { drop_off_rate: 50, lost_visitors: 1011 } });
  expect(review.by_utm_source.find(item => item.campaign_source === "tiny")?.recommendation_eligible).toBe(false);
  expect(review.recommendation.status).toBe("ready");
});

it("recommends a primary-only journey before a one-visitor drop and ignores expired referrals", async () => {
  await step("east", "start", 1, "east", "human_browser", 12);
  await step("east", "enroll", 2, "east");
  const review = (await activationReport()).activation_review;
  expect(review.largest_segment_drop_off?.largest_drop_off).toMatchObject({ from_stage: "primary_cta_clicked", lost_visitors: 11 });
  expect(review.largest_campaign_drop_off?.low_confidence_drop_off).toMatchObject({ from_stage: "registered", from_visitors: 1 });
  await pool.query(`INSERT INTO visits(ip_hash,path,referrer_host,created_at)
    SELECT md5(n::text),'/','archive.test',now()-interval '31 days' FROM generate_series(1,80) n
    UNION ALL SELECT md5('now'),'/','recent.test',now()`);
  expect(await traffic()).toMatchObject({ window_days: 30, rows: [{ referrer_host: "recent.test", visits: 1 }] });
  expect((await traffic(0)).rows[0]).toMatchObject({ referrer_host: "archive.test", visits: 80 });
});
