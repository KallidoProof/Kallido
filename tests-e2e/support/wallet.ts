import type { Page } from "@playwright/test";

/** Valid Solana addresses: base58 of 32 bytes filled with 90, 91 and 92. */
const addresses: Record<number, string> = {
  90: "75hbt6uvDqjPZ9WgFtMhBnTeyHw7cinoHiz4FD2vEz2d",
  91: "79cu2QNvp92chEmBhBgcUfERDT9KHnUcr8eiJb5WzKML",
  92: "7DYCAhqwQSKqqL1h8V1XmY1BTcMWxrASQYKNMy87jeg3",
};
const address = (index: number) => addresses[index];

/**
 * Installs a Wallet Standard wallet that approves everything, and stubs the
 * network endpoints the payment flow reads. Nothing reaches a real cluster.
 */
export async function paymentPreview(page: Page) {
  const wallet = address(90);
  await page.addInitScript(account => {
    localStorage.setItem("kallido_wallet", "dispatch");
    const publicKey = new Uint8Array(32).fill(7);
    const standardAccount = Object.freeze({
      address: account, publicKey, chains: ["solana:mainnet"], features: ["solana:signMessage", "solana:signAndSendTransaction"],
    });
    const wallet = {
      version: "1.0.0", name: "Dispatch", chains: ["solana:mainnet", "solana:devnet"],
      icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>",
      accounts: [standardAccount],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [standardAccount] }) },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => undefined },
        "standard:events": { version: "1.0.0", on: () => () => undefined },
        "solana:signMessage": { version: "1.0.0", signMessage: async (...inputs: { message: Uint8Array }[]) =>
          inputs.map(({ message }) => ({ signedMessage: message, signature: new Uint8Array(64).fill(5) })) },
        "solana:signAndSendTransaction": { version: "1.0.0", signAndSendTransaction: async (...inputs: unknown[]) =>
          inputs.map(() => ({ signature: new Uint8Array(64).fill(173) })) },
      },
    };
    const register = (event: Event) => {
      const api = (event as CustomEvent<{ register: (w: unknown) => void }>).detail;
      api.register(wallet);
    };
    window.addEventListener("wallet-standard:app-ready", register);
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", {
      detail: (api: { register: (w: unknown) => void }) => api.register(wallet),
    }));
  }, wallet);

  const kallido = { token: address(91), receiver_address: address(92), token_program: "TokenzQdBNbLqP5VEhdkAS5EPFLC1PHnBqCXEpPxuEb",
    available: true, decimals: 6, kallido_usd_rate: .01, price_kallido: "1000000" };
  for (const [path, json] of Object.entries({
    "/v1/chain": { chain_id: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", cluster: "mainnet", name: "Solana",
      rpc_url: "http://127.0.0.1:1", explorer_url: "https://explorer.solana.com",
      memo_program: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", memo_prefix: "kallido:v1:", kallido_mint: kallido.token, treasury: kallido.receiver_address },
    "/v1/chain/blockhash": { blockhash: "7DYCAhqwQSKqqL1h8V1XmY1BTcMWxrASQYKNMy87jeg3", last_valid_block_height: 1000 },
    "/api/auth/me": { id: 1, walletAddress: wallet, firstName: "Demo", lastName: "Dispatch" },
    "/v1/pricing": { price_usd: .01, kallido },
  })) await page.route("**" + path, route => route.fulfill({ json }));
  await page.route("**/v1/chain/signature/*", route => route.fulfill({ json: { status: "confirmed", slot: 1 } }));
  await page.route("**/v1/records/by-hash/*", route => route.fulfill({
    status: 404, json: { error: { code: "not_found", message: "Record not found" } },
  }));
  let submissions = 0;
  await page.route("**/api/anchors", route => {
    if (route.request().method() !== "POST") return route.fulfill({ json: [] });
    submissions++;
    const chainStatus = submissions === 1 ? "pending" : "confirmed";
    return route.fulfill({ json: { chainStatus, id: "dispatch-" + submissions } });
  });
  return () => submissions;
}
