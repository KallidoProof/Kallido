import { sql } from "drizzle-orm";
import { db } from "./db";

// Ownership constraints are checked at statement end. Change the parent and both dependents together.
export function transferTrial(source: string, destination: string, key?: string) {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT id FROM users WHERE id = ${source} FOR UPDATE`);
    if (key) {
      const locked = await tx.execute(sql`SELECT id FROM api_keys WHERE id = ${key} AND user_id = ${source} FOR UPDATE`);
      if (!locked.rows.length) throw new Error("already_claimed");
    }
    const moved = await tx.execute(sql`
      WITH identities AS (UPDATE agents SET owner_account_id = ${destination} WHERE owner_account_id = ${source}),
      records AS (UPDATE anchors SET user_id = ${destination} WHERE user_id = ${source} RETURNING id),
      quotes AS (UPDATE commerce_checkouts SET user_id = ${destination} WHERE user_id = ${source}),
      credentials AS (
        UPDATE api_keys SET user_id = ${destination}, name = regexp_replace(name, '^Trial: ', '')
        WHERE user_id = ${source} RETURNING id
      )
      SELECT (SELECT count(*)::int FROM records) AS records, (SELECT count(*)::int FROM credentials) AS keys`);
    return { records: Number(moved.rows[0].records), keys: Number(moved.rows[0].keys) };
  });
}
