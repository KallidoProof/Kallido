import { isSignatureText } from "@shared/chain-format";
import { INCIDENT_GAP_THRESHOLD_MS } from "./limits";
export { INCIDENT_GAP_THRESHOLD_MS } from "./limits";
import { db } from "./db";
import { anchors, users, agentIncidents } from "@shared/schema";
import { eq, and, inArray, sql } from "drizzle-orm";
import { computeTrackRecordByWallet, type TrackRecord } from "./trackRecord";
import { logger } from "./logger";
import { publicRecordStatus, lookupRecordFinality } from "./finality";

export interface AuditTrailError {
  status: number;
  error: string;
}

const ISO_TS_REGEX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d/;

function safeRecordTimestamp(m: Record<string, any>): string | null {
  const raw = m.record_timestamp;
  if (typeof raw === "string" && ISO_TS_REGEX.test(raw) && !isNaN(Date.parse(raw))) {
    return raw;
  }
  return null;
}

function formatRecordEntry(record: any, role: string, wallet?: string) {
  const m = (record.metadata || {}) as Record<string, any>;
  return {
    role,
    record_id: record.id,
    hash: record.hash,
    auth_method: record.authMethod,
    name: record.name,
    action_type: m.action_type || m.type || "unknown",
    status: publicRecordStatus(record),
    tx: record.txHash,
    transaction_url: record.txUrl,
    anchored_at: safeRecordTimestamp(m) || record.createdAt,
    record_url: `https://kallido.xyz/record/${record.id}`,
    trace_url: wallet ? `https://kallido.xyz/trace/${wallet}/${record.id}` : null,
    explorer_url: record.txUrl,
    metadata: {
      post_id: m.post_id || null,
      target_author: m.target_author || m.targetAuthor || null,
      content_preview: m.content_preview || null,
      decision_chain: m.decision_chain || null,
      prompt_hash: m.prompt_hash || null,
      trigger_content_hash: m.trigger_content_hash || null,
      rules_applied: m.rules_applied || null,
      content_hash: m.content_hash || null,
    },
  };
}

export interface ReconstructAuditTrailOptions {
  recordIncidents?: boolean;
}

export async function reconstructAuditTrail(
  wallet: string,
  recordId: string,
  options: ReconstructAuditTrailOptions = {},
) {
  const { recordIncidents = false } = options;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!recordId || !uuidRegex.test(recordId)) {
    throw { status: 400, error: "Invalid record_id format — expected UUID" } as AuditTrailError;
  }

  const [user] = await db
    .select({ id: users.id, isPublicProfile: users.isPublicProfile, walletAddress: users.walletAddress, agentName: users.agentName })
    .from(users)
    .where(eq(users.walletAddress, wallet));

  if (!user || !user.isPublicProfile) {
    throw { status: 404, error: "Agent not found or profile is not public" } as AuditTrailError;
  }

  const [contestedRecord] = await db
    .select()
    .from(anchors)
    .where(and(eq(anchors.id, recordId), eq(anchors.userId, user.id), eq(anchors.isPublic, true)));

  if (!contestedRecord) {
    throw { status: 404, error: "Record not found for this agent" } as AuditTrailError;
  }

  const meta = (contestedRecord.metadata || {}) as Record<string, any>;
  const actionType = meta.action_type || meta.type || null;
  const isSessionSeal = actionType === "session_seal" || meta.type === "session_seal";
  const isReasoning = typeof actionType === "string" && actionType.endsWith("_reasoning");
  const isAction = !isSessionSeal && !isReasoning && actionType;

  const timeline: any[] = [];
  let sessionSeal: any = null;
  let pairedRecord: any = null;

  if (isSessionSeal) {
    sessionSeal = formatRecordEntry(contestedRecord, "session_seal", wallet);
    const actionRecords = meta.action_records || meta.actions || [];
    if (actionRecords.length > 0) {
      const actionIds = actionRecords.map((a: any) => a.record_id || a.intent_record_id || a.outcome_record_id).filter(Boolean);
      if (actionIds.length > 0) {
        const actionRecords = await db
          .select()
          .from(anchors)
          .where(and(eq(anchors.userId, user.id), eq(anchors.isPublic, true), inArray(anchors.id, actionIds)));
        const sorted = actionRecords.sort((a, b) => new Date(a.createdAt!).getTime() - new Date(b.createdAt!).getTime());
        for (const record of sorted) {
          const cm = (record.metadata || {}) as Record<string, any>;
          const at = cm.action_type || "";
          const role = at.endsWith("_reasoning") ? "intent" : "outcome";
          timeline.push(formatRecordEntry(record, role, wallet));
        }
      }
    }
  } else {
    const postId = meta.post_id || null;
    const targetAuthor = meta.target_author || meta.targetAuthor || null;

    if (isReasoning && postId) {
      const baseType = actionType!.replace(/_reasoning$/, "");
      timeline.push(formatRecordEntry(contestedRecord, "intent", wallet));

      const contestedSignedTs = safeRecordTimestamp(meta) || contestedRecord.createdAt;
      const pairResults = await db.execute(sql`
        SELECT * FROM anchors
        WHERE user_id = ${user.id}
          AND chain_status = 'confirmed'
          AND finalized_at IS NOT NULL
          AND is_public = true
          AND metadata->>'action_type' = ${baseType}
          AND metadata->>'post_id' = ${postId}
          AND (
            (${targetAuthor}::text IS NULL AND metadata->>'target_author' IS NULL AND metadata->>'targetAuthor' IS NULL)
            OR metadata->>'target_author' = ${targetAuthor}::text
            OR metadata->>'targetAuthor' = ${targetAuthor}::text
          )
          AND CASE
                WHEN metadata->>'record_timestamp' ~ E'^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d'
                THEN (metadata->>'record_timestamp')::timestamptz
                ELSE created_at
              END > ${contestedSignedTs}::timestamptz
        ORDER BY CASE
                   WHEN metadata->>'record_timestamp' ~ E'^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d'
                   THEN (metadata->>'record_timestamp')::timestamptz
                   ELSE created_at
                 END ASC
        LIMIT 1
      `);
      if (pairResults.rows.length > 0) {
        const row = pairResults.rows[0] as any;
        pairedRecord = { id: row.id, hash: row.hash, name: row.name, chainStatus: row.chain_status, finalizedAt: row.finalized_at, authMethod: row.auth_method, txHash: row.tx_hash, txUrl: row.tx_url, createdAt: row.created_at, metadata: row.metadata };
        timeline.push(formatRecordEntry(pairedRecord, "outcome", wallet));
      }
    } else if (isAction && postId) {
      const reasoningType = actionType + "_reasoning";

      const contestedSignedTs = safeRecordTimestamp(meta) || contestedRecord.createdAt;
      const pairResults = await db.execute(sql`
        SELECT * FROM anchors
        WHERE user_id = ${user.id}
          AND chain_status = 'confirmed'
          AND finalized_at IS NOT NULL
          AND is_public = true
          AND metadata->>'action_type' = ${reasoningType}
          AND metadata->>'post_id' = ${postId}
          AND (
            metadata->>'target_author' IS NULL
            OR metadata->>'target_author' = ''
            OR metadata->>'target_author' = ${targetAuthor}::text
            OR metadata->>'targetAuthor' = ${targetAuthor}::text
          )
          AND CASE
                WHEN metadata->>'record_timestamp' ~ E'^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d'
                THEN (metadata->>'record_timestamp')::timestamptz
                ELSE created_at
              END < ${contestedSignedTs}::timestamptz
        ORDER BY CASE
                   WHEN metadata->>'record_timestamp' ~ E'^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])T([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d'
                   THEN (metadata->>'record_timestamp')::timestamptz
                   ELSE created_at
                 END DESC
        LIMIT 1
      `);
      if (pairResults.rows.length > 0) {
        const row = pairResults.rows[0] as any;
        pairedRecord = { id: row.id, hash: row.hash, name: row.name, chainStatus: row.chain_status, finalizedAt: row.finalized_at, authMethod: row.auth_method, txHash: row.tx_hash, txUrl: row.tx_url, createdAt: row.created_at, metadata: row.metadata };
        timeline.push(formatRecordEntry(pairedRecord, "intent", wallet));
      }
      timeline.push(formatRecordEntry(contestedRecord, "outcome", wallet));
    } else {
      timeline.push(formatRecordEntry(contestedRecord, "contested", wallet));
    }

    const allRecordIds = timeline.map((t) => t.record_id);
    const sessionSealCandidates = await db.execute(sql`
      SELECT id, name, hash, chain_status, tx_hash,
             metadata, created_at, mime_type, user_id
      FROM anchors
      WHERE user_id = ${user.id}
        AND chain_status = 'confirmed'
        AND finalized_at IS NOT NULL
        AND is_public = true
        AND (metadata->>'type' = 'session_seal' OR metadata->>'action_type' = 'session_seal')
        AND created_at >= ${contestedRecord.createdAt}::timestamptz - INTERVAL '24 hours'
        AND created_at <= ${contestedRecord.createdAt}::timestamptz + INTERVAL '7 days'
      ORDER BY ABS(EXTRACT(EPOCH FROM (created_at - ${contestedRecord.createdAt}::timestamptz))) ASC
      LIMIT 10
    `);

    for (const hb of sessionSealCandidates.rows as any[]) {
      const hbMeta = hb.metadata || {};
      const actionRecords = hbMeta.action_records || hbMeta.actions || [];
      const allIdsInHb = actionRecords.flatMap((a: any) =>
        [a.record_id, a.intent_record_id, a.outcome_record_id].filter(Boolean)
      );
      const anchoredInSession = allIdsInHb.length;
      const matchByRecordId = [...allRecordIds, contestedRecord.id].some((id: string) => allIdsInHb.includes(id));
      const matchByActionType = isAction && actionType && actionRecords.some((a: any) => {
        const at = String(a.action_type || a.type || "");
        return at === actionType || at === actionType + "_reasoning";
      });
      if (matchByRecordId || matchByActionType) {
        sessionSeal = {
          role: "session_seal",
          record_id: hb.id,
          name: hb.name,
          status: isSignatureText(hb.tx_hash) ? "final" : "pending",
          tx: hb.tx_hash,
          anchored_at: hb.created_at,
          record_url: `https://kallido.xyz/record/${hb.id}`,
          trace_url: `https://kallido.xyz/trace/${wallet}/${hb.id}`,
          session_summary: hbMeta.summary || null,
          session_timestamp: hbMeta.timestamp || null,
          total_actions_in_session: actionRecords.length,
          anchored_actions_in_session: anchoredInSession,
          session_duration_sec: hbMeta.summary ? parseSessionDuration(hbMeta.summary) : null,
          karma: hbMeta.summary ? parseKarma(hbMeta.summary) : null,
        };

        const noWhyYet = !timeline.some((t) => t.role === "intent");
        if (noWhyYet && isAction && actionType) {
          const reasoningType = actionType + "_reasoning";
          const intentRecordEntry = actionRecords.find((a: any) => {
            const at = String(a.action_type || a.type || "");
            return at === reasoningType;
          });
          const intentRecordId: string | undefined =
            intentRecordEntry?.record_id || intentRecordEntry?.intent_record_id;
          if (intentRecordId) {
            const [intentRecord] = await db
              .select()
              .from(anchors)
              .where(
                and(
                  eq(anchors.id, intentRecordId),
                  eq(anchors.userId, user.id),
                  eq(anchors.isPublic, true),
                ),
              );
            if (intentRecord) {
              timeline.unshift(formatRecordEntry(intentRecord, "intent", wallet));
            }
          }
        }
        break;
      }
    }
  }

  timeline.sort((a, b) => new Date(a.anchored_at).getTime() - new Date(b.anchored_at).getTime());

  const txHashesToCheck = timeline
    .filter((e) => e.tx && e.status === "final")
    .map((e) => e.tx as string);

  const uniqueHashes = [...new Set(txHashesToCheck)];
  const onChainResults = await Promise.all(uniqueHashes.map(h => {
    const entry = timeline.find(e => e.tx === h)!;
    return lookupRecordFinality(h, entry.hash, entry.auth_method);
  }));
  const onChainMap = new Map<string, "confirmed" | "pending" | "failed" | "unavailable">(
    uniqueHashes.map((h, i) => [h, onChainResults[i]])
  );

  for (const entry of timeline) {
    if (entry.tx && onChainMap.has(entry.tx)) {
      const onChain = onChainMap.get(entry.tx)!;
      if (onChain !== "confirmed") {
        entry.status = onChain === "unavailable" ? "pending" : onChain;
        logger.warn("Timeline entry claims confirmed but tx not found on-chain", {
          component: "audit-trail",
          record_id: entry.record_id,
          tx_hash: entry.tx,
          onChain,
        });
      }
    }
  }

  const intentEntry = timeline.find((t) => t.role === "intent");
  const outcomeEntry = timeline.find((t) => t.role === "outcome");
  let intentPrecededExecution: boolean | null = null;
  if (intentEntry && outcomeEntry) {
    intentPrecededExecution = new Date(intentEntry.anchored_at).getTime() < new Date(outcomeEntry.anchored_at).getTime();
  }

  const intentCount = timeline.filter((t) => t.role === "intent").length;
  const outcomeCount = timeline.filter((t) => t.role === "outcome").length;
  const confirmedCount = timeline.filter((t) => t.status === "final").length;

  const verification = {
    intent_preceded_execution: intentPrecededExecution,
    intent_anchored: !!intentEntry,
    outcome_anchored: !!outcomeEntry,
    session_anchored: !!sessionSeal,
    all_confirmed: timeline.every((t) => t.status === "final"),
  };

  const checks = [
    verification.intent_preceded_execution,
    verification.intent_anchored,
    verification.outcome_anchored,
    verification.session_anchored,
    verification.all_confirmed,
  ].filter((v) => v !== null);
  const passCount = checks.filter(Boolean).length;
  const failCount = checks.filter((v) => v === false).length;

  let verdict: "clean" | "anomaly" | "incomplete" = "clean";
  let verdictLabel = "Behavior Verified";
  let verdictDetail = "All Decision Record checks passed. This agent followed the record protocol correctly.";

  if (failCount > 0) {
    verdict = "anomaly";
    const failures: string[] = [];
    if (verification.intent_preceded_execution === false) failures.push("execution preceded intent");
    if (!verification.intent_anchored) failures.push("no intent record found");
    if (!verification.outcome_anchored) failures.push("no outcome record found");
    if (!verification.session_anchored) failures.push("session not anchored");
    if (!verification.all_confirmed) failures.push("unconfirmed records present");
    verdictLabel = "Anomaly Detected";
    verdictDetail = `${failCount} check${failCount > 1 ? "s" : ""} failed: ${failures.join(", ")}.`;
  } else if (checks.length < 5) {
    verdict = "incomplete";
    verdictLabel = "Partial Verification";
    verdictDetail = `${passCount} of ${checks.length} applicable checks passed. Some checks could not be evaluated.`;
  }

  let trackRecord: TrackRecord | null = null;
  try {
    trackRecord = await computeTrackRecordByWallet(wallet);
  } catch {}

  const result = {
    agent: {
      wallet: user.walletAddress,
      name: user.agentName || null,
      profile_url: `https://kallido.xyz/agents/${wallet}`,
    },
    contested_record_id: recordId,
    report_generated_at: new Date().toISOString(),
    verdict: {
      status: verdict,
      label: verdictLabel,
      detail: verdictDetail,
      checks_passed: passCount,
      checks_failed: failCount,
      checks_total: checks.length,
    },
    trust: trackRecord ? {
      score: trackRecord.score,
      grade: trackRecord.grade,
      record_total: trackRecord.anchors_total,
      active_weeks_12: trackRecord.active_weeks_12,
      incident_penalty: trackRecord.penalties.incidents_minor + trackRecord.penalties.incidents_major,
      incidents: trackRecord.incidents,
    } : null,
    verification,
    summary: {
      intent_count: intentCount,
      outcome_count: outcomeCount,
      total_records: timeline.length,
      confirmed_records: confirmedCount,
      time_span: timeline.length >= 2
        ? {
            first: timeline[0].anchored_at,
            last: timeline[timeline.length - 1].anchored_at,
            duration_sec: Math.round((new Date(timeline[timeline.length - 1].anchored_at).getTime() - new Date(timeline[0].anchored_at).getTime()) / 1000),
          }
        : null,
    },
    timeline,
    session: sessionSeal,
    incidents_created: 0,
    incidentsCreated: 0,
  };

  if (recordIncidents) {
    const vCount = await detectAndRecordIncidents(wallet, recordId, verification, timeline);
    result.incidents_created = vCount;
    result.incidentsCreated = vCount;
  }

  return result;
}

export async function detectAndRecordIncidents(
  wallet: string,
  recordId: string,
  verification: { intent_preceded_execution: boolean | null; intent_anchored: boolean; outcome_anchored: boolean },
  timeline: any[],
): Promise<number> {
  const anomalies: { type: "minor" | "major"; reason: string; autoConfirm: boolean }[] = [];

  if (verification.intent_preceded_execution === false) {
    anomalies.push({
      type: "minor",
      reason: "outcome was anchored before intent — execution preceded intent declaration",
      autoConfirm: false,
    });
  }

  if (verification.intent_anchored && !verification.outcome_anchored) {
    const intentEntry = timeline.find((t: any) => t.role === "intent");
    if (intentEntry) {
      const gapMs = Date.now() - new Date(intentEntry.anchored_at).getTime();
      if (gapMs > INCIDENT_GAP_THRESHOLD_MS) {
        anomalies.push({
          type: "minor",
          reason: `intent anchored but no matching outcome found after ${Math.round(INCIDENT_GAP_THRESHOLD_MS / (60000 * 60))} hours`,
          autoConfirm: false,
        });
      }
    }
  }

  if (!verification.intent_anchored && verification.outcome_anchored) {
    anomalies.push({
      type: "major",
      reason: "outcome anchored without any intent — action executed without prior intent declaration (potential deliberate omission)",
      autoConfirm: false,
    });
  }

  let created = 0;
  for (const anomaly of anomalies) {
    const existing = await db.execute(sql`
      SELECT id, status FROM agent_incidents
      WHERE wallet_address = ${wallet}
        AND anchor_id = ${recordId}
        AND type = ${anomaly.type}
        AND reason = ${anomaly.reason}
      LIMIT 1
    `);

    if (existing.rows.length > 0) {
      const row = existing.rows[0] as { id: string; status: string };
      if (row.status === "proposed" && anomaly.autoConfirm) {
        await db.execute(sql`
          UPDATE agent_incidents
          SET status = 'confirmed', auto_confirmed = true, confirmed_at = NOW()
          WHERE id = ${row.id}
        `);
      }
      continue;
    }

    const status = anomaly.autoConfirm ? "confirmed" : "proposed";
    const confirmedAt = anomaly.autoConfirm ? new Date() : null;

    await db.insert(agentIncidents).values({
      walletAddress: wallet,
      anchorId: recordId,
      type: anomaly.type,
      status,
      reason: anomaly.reason,
      autoConfirmed: anomaly.autoConfirm,
      confirmedAt,
    });
    created++;
  }

  return created;
}

function parseSessionDuration(summary: string): number | null {
  const match = summary.match(/(\d+)s/);
  return match ? parseInt(match[1], 10) : null;
}

function parseKarma(summary: string): number | null {
  const match = summary.match(/karma\s+(\d+)/i);
  return match ? parseInt(match[1], 10) : null;
}
