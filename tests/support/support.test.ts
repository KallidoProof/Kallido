import { afterAll, describe, expect, it } from "vitest";
import { pool } from "../../server/db";
import { call, createAccount, digest, removeAccounts, signIn } from "./index";

afterAll(async () => {
  await removeAccounts();
  await pool.end();
});

describe("test support", () => {
  it("creates an account whose key and wallet session both work", async () => {
    const account = await createAccount({ name: "support-check", credits: 2 });
    const me = await call("/v1/agents/me", { key: account.key });
    expect(me.status).toBe(200);
    const session = await call("/api/auth/me", { cookie: await signIn(account) });
    expect(session.body.walletAddress).toBe(account.wallet);
    expect(digest()).toMatch(/^[0-9a-f]{64}$/);
  });

  it("removes the accounts it created", async () => {
    const account = await createAccount();
    await removeAccounts();
    const { rows } = await pool.query("SELECT 1 FROM users WHERE id = $1", [account.id]);
    expect(rows).toHaveLength(0);
  });
});
