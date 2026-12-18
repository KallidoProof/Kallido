import { expect, test, type Page } from "@playwright/test";
import bs58 from "bs58";

const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const SIGNER = "75hbt6uvDqjPZ9WgFtMhBnTeyHw7cinoHiz4FD2vEz2d";
const TX = "4TwbQsGBB6SLcJrWC9t6tQM1PpvuE75X1PWr3stFaSkaHe9vJHVvos6EQpiFXzgHhHeYts8R3iUZaUPCyGSajtry";
const HASH = "c".repeat(64);

async function record(page: Page, memoHash: string) {
  const chain = { chain_id: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", cluster: "mainnet", name: "Solana",
    rpc_url: "https://api.mainnet-beta.solana.com", official_rpc_url: "https://api.mainnet-beta.solana.com",
    explorer_url: "https://explorer.solana.com", memo_program: MEMO, memo_prefix: "kallido:v1:", signer_address: SIGNER,
    kallido_mint: null, treasury: null };
  await page.route("**/v1/chain", (route) => route.fulfill({ json: chain }));
  await page.route("**/v1/records/dispatch", (route) => route.fulfill({ json: {
    status: "final", record_id: "dispatch", name: "route.txt", anchored_at: "2026-10-11T12:23:34Z", hash: HASH, metadata: {},
    chain: { id: chain.chain_id, name: "Solana", cluster: "mainnet", tx: TX, explorer_url: `https://explorer.solana.com/tx/${TX}`, status: "final" },
  } }));
  const asked: string[] = [];
  // The real page fetches this origin directly, so the response also proves the CSP lets it through.
  await page.route("https://api.mainnet-beta.solana.com/**", async (route) => {
    const { method } = route.request().postDataJSON();
    asked.push(method);
    const result = method === "getSignatureStatuses"
      ? { context: { slot: 1 }, value: [{ confirmationStatus: "finalized", err: null }] }
      : { slot: 312_400_118, blockTime: 1_760_185_414, meta: { err: null },
        transaction: { message: { accountKeys: [SIGNER, MEMO],
          instructions: [{ programIdIndex: 1, data: bs58.encode(Buffer.from(`kallido:v1:${memoHash}|name:route.txt`)) }] } } };
    await route.fulfill({ json: { jsonrpc: "2.0", id: 1, result } });
  });
  await page.goto("/record/dispatch");
  await page.getByTestId("button-ledger-check").click();
  return asked;
}

test("a record is re-checked against a Solana node from the browser", async ({ page }) => {
  const blocked: string[] = [];
  page.on("console", (m) => { if (/Content Security Policy/.test(m.text())) blocked.push(m.text()); });
  const asked = await record(page, HASH);
  await expect(page.getByTestId("text-ledger-verdict")).toHaveText(/Verified on Solana without Kallido/i);
  for (const id of ["found", "succeeded", "memo", "signer", "finality"]) {
    await expect(page.getByTestId("ledger-step-" + id)).toHaveAttribute("data-state", "ok");
  }
  expect(asked.sort()).toEqual(["getSignatureStatuses", "getTransaction"]);
  expect(blocked).toEqual([]);
});

test("a memo for different bytes fails the check", async ({ page }) => {
  await record(page, "d".repeat(64));
  await expect(page.getByTestId("ledger-step-memo")).toHaveAttribute("data-state", "bad");
  await expect(page.getByTestId("text-ledger-verdict")).toHaveText(/does not check out/i);
});
