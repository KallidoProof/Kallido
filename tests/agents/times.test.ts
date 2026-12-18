import { expect, it } from "vitest";
import { pool } from "../../server/db";
import { call } from "../support";
import { person, prepare } from "./fixtures";

prepare();

const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

it("reports endorsement times as UTC ISO strings on public reads", async () => {
  const subject = await person();
  const endorser = await person();
  const issued = new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 678));
  const expires = new Date(Date.now() + 86_400_000 * 30);
  await pool.query(`INSERT INTO endorsements
    (subject_wallet,endorser_wallet,endorser_name,domain,framework,title,expires_at,created_at)
    VALUES ($1,$2,'Reviewer','finance','SOC 2','Reviewed',$3,$4)`,
    [subject.wallet, endorser.wallet, expires, issued]);

  const listed = await call("/v1/agents/" + subject.wallet + "/endorsements");
  expect(listed.status).toBe(200);
  expect(listed.body.results[0]).toMatchObject({ created_at: issued.toISOString(), expires_at: expires.toISOString() });

  const profile = await call("/v1/endorsers/" + endorser.wallet);
  expect(profile.status).toBe(200);
  expect(profile.body).toMatchObject({ firstIssuedAt: issued.toISOString(), lastIssuedAt: issued.toISOString() });
  expect(profile.body.endorsements[0].created_at).toBe(issued.toISOString());
  expect(profile.body.endorsements[0].revoked_at).toBeNull();
  for (const value of [listed.body.results[0].created_at, profile.body.firstIssuedAt]) expect(value).toMatch(iso);
});
