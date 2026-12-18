import { toRecordDetail } from "../routes/record-shape";
import { z } from "zod";
import { db } from "../db";
import { anchors, users } from "@shared/schema";
import { eq, sql, and, or } from "drizzle-orm";
import { logger } from "../logger";
import { safeErrMsg } from "../routes/helpers";
import { recordRecordVerificationMilestone } from "../conversion-telemetry";
import { publicRecordStatus } from "../finality";

import { type Context, tool } from "./tool";

export function lookup({ baseUrl, request }: Context) {
  return [
    tool({
      name: "check_record",
      description: "Look up a public record by ID. Compare your local digest with hash and check status and chain.tx.",
      input: {
      record_id: z.string().describe("Use the entry's UUID from record_id."),
    },
      run: async ({ record_id }) => {
      try {
        const [record] = await db.select().from(anchors).where(eq(anchors.id, record_id));
        if (!record || !record.isPublic) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "not_found", message: "Record not found" }) }], isError: true };
        }

        if (!record.userId) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "not_found", message: "Record not found" }) }], isError: true };
        }
        const [owner] = await db.select({
          isPublicProfile: users.isPublicProfile,
          isTrial: users.isTrial,
        }).from(users).where(eq(users.id, record.userId));
        if (!owner?.isPublicProfile && !owner?.isTrial) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "not_found", message: "Record not found" }) }], isError: true };
        }
        const ordinalResult = await db.execute(sql`
          SELECT record_ordinal
          FROM (
            SELECT
              id,
              ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC)::int AS record_ordinal
            FROM anchors
            WHERE user_id = ${record.userId}
              AND auth_method != 'onboarding'
              AND chain_status = 'confirmed'
              AND finalized_at IS NOT NULL
              AND tx_hash ~ '^[1-9A-HJ-NP-Za-km-z]{86,88}$'
          ) ranked
          WHERE id = ${record.id}
        `);
        const ordinal = Number((ordinalResult.rows[0] as any)?.record_ordinal ?? 0);
        const status = publicRecordStatus(record);
        const isConfirmed = status === "final";
        if (request && isConfirmed && (ordinal === 1 || ordinal === 2)) {
          void recordRecordVerificationMilestone(request, record.id, ordinal);
        }

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(toRecordDetail(record)),
          }],
        };
      } catch (error: any) {
        logger.error("check_record MCP tool error", { error: String(error) });
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "verification_failed", message: safeErrMsg(error) }) }], isError: true };
      }
    }
    }),
    tool({
      name: "fetch_record",
      description: "Read a public entry as JSON for processing or Markdown for review.",
      input: {
      record_id: z.string().describe("Use the entry's UUID from record_id."),
      format: z.enum(["json", "md"]).default("json").describe("Choose md for Markdown or keep the json default."),
    },
      run: async ({ record_id, format }) => {
      try {
        const [record] = await db.select().from(anchors).where(eq(anchors.id, record_id));
        if (!record || !record.isPublic) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "not_found", message: "Record not found" }) }], isError: true };
        }

        if (!record.userId) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "not_found", message: "Record not found" }) }], isError: true };
        }
        const [owner] = await db.select({ isPublicProfile: users.isPublicProfile, isTrial: users.isTrial }).from(users).where(eq(users.id, record.userId));
        if (!owner?.isPublicProfile && !owner?.isTrial) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "not_found", message: "Record not found" }) }], isError: true };
        }

        if (format === "md") {
          const entry = toRecordDetail(record);
          const md = `# Kallido record

**Record ID:** ${entry.record_id}
**File:** ${entry.name}
**SHA-256:** \`${entry.hash}\`
**Author:** ${entry.author ?? "Unspecified"}
**Anchored at:** ${entry.anchored_at}
**Status:** ${entry.status}

## Chain

- Network: ${entry.chain.name} (${entry.chain.id})
- Transaction: ${entry.chain.tx ?? "Pending"}
- Explorer: ${entry.chain.explorer_url ?? "Unavailable"}

[Public record](${entry.record_url}) · [Record sheet](${baseUrl}/v1/records/${entry.record_id}/sheet.pdf)
`;
          return { content: [{ type: "text" as const, text: md }] };
        }

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(toRecordDetail(record)),
          }],
        };
      } catch (error: any) {
        logger.error("fetch_record MCP tool error", { error: String(error) });
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "retrieval_failed", message: safeErrMsg(error) }) }], isError: true };
      }
    }
    }),
  ];
}
