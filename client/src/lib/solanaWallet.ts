import bs58 from "bs58";
import { apiErrorMessage } from "./api-error";
import { createSignInMessage, SIGN_IN_STATEMENT } from "@shared/signin";

/**
 * Wallet Standard discovery (the protocol Phantom, Solflare and Backpack implement).
 * The app announces itself; wallets register through a window event.
 */
export interface StandardAccount {
  address: string;
  publicKey: Uint8Array;
  chains: readonly string[];
  features: readonly string[];
}

type ConnectFeature = { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly StandardAccount[] }> };
type DisconnectFeature = { disconnect(): Promise<void> };
type SignMessageFeature = {
  signMessage(...inputs: { account: StandardAccount; message: Uint8Array }[]): Promise<readonly { signedMessage: Uint8Array; signature: Uint8Array }[]>;
};
type SignAndSendFeature = {
  signAndSendTransaction(...inputs: { account: StandardAccount; transaction: Uint8Array; chain: string; options?: Record<string, unknown> }[]): Promise<readonly { signature: Uint8Array }[]>;
};

export interface StandardWallet {
  name: string;
  icon: string;
  version: string;
  chains: readonly string[];
  accounts: readonly StandardAccount[];
  features: Record<string, unknown> & {
    "standard:connect"?: ConnectFeature;
    "standard:disconnect"?: DisconnectFeature;
    "solana:signMessage"?: SignMessageFeature;
    "solana:signAndSendTransaction"?: SignAndSendFeature;
  };
}

export type WalletInfo = { name: string; icon: string; id: string };
export type DiscoveredWallet = { wallet: StandardWallet; info: WalletInfo };

export interface ChainConfig {
  chain_id: string;
  cluster: "mainnet" | "devnet" | "localnet";
  name: string;
  rpc_url: string;
  official_rpc_url?: string;
  explorer_url: string;
  memo_program: string;
  memo_prefix: string;
  signer_address: string | null;
  kallido_mint: string | null;
  treasury: string | null;
}

/** Wallet Standard chain identifier for a cluster. */
export const standardChain = (cluster: ChainConfig["cluster"]) => `solana:${cluster}`;

const isSolanaWallet = (wallet: StandardWallet) =>
  !!wallet?.features?.["standard:connect"] && !!wallet.features["solana:signMessage"] &&
  (wallet.chains ?? []).some((chain) => chain.startsWith("solana:"));

let snapshot: DiscoveredWallet[] = [];
let discovering = false;
const changes = new EventTarget();

function register(...wallets: StandardWallet[]) {
  for (const wallet of wallets) {
    if (!isSolanaWallet(wallet)) continue;
    const icon = typeof wallet.icon === "string" && wallet.icon.startsWith("data:image/") ? wallet.icon : "";
    const id = wallet.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    snapshot = [...snapshot.filter((entry) => entry.info.id !== id), { wallet, info: { name: wallet.name, icon, id } }];
  }
  changes.dispatchEvent(new Event("change"));
  return () => {
    snapshot = snapshot.filter((entry) => !wallets.includes(entry.wallet));
    changes.dispatchEvent(new Event("change"));
  };
}

export function startWalletDiscovery() {
  if (typeof window === "undefined" || discovering) return;
  discovering = true;
  const api = Object.freeze({ register });
  window.addEventListener("wallet-standard:register-wallet", (event) => {
    const callback = (event as CustomEvent<(api: { register: typeof register }) => void>).detail;
    try { callback?.(api); } catch { /* A misbehaving wallet must not break discovery. */ }
  });
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
}

export const getWalletsSnapshot = () => snapshot;

export function subscribeWallets(listener: () => void) {
  changes.addEventListener("change", listener);
  return () => changes.removeEventListener("change", listener);
}

let chainConfigPromise: Promise<ChainConfig> | null = null;

export function getChainConfig(): Promise<ChainConfig> {
  if (!chainConfigPromise) {
    chainConfigPromise = fetch("/v1/chain", { credentials: "include" }).then(async (r) => {
      if (!r.ok) throw new Error("Cannot load network configuration");
      return (await r.json()) as ChainConfig;
    });
    chainConfigPromise.catch(() => { chainConfigPromise = null; });
  }
  return chainConfigPromise;
}

const WALLET_HINT = "kallido_wallet";
let activeWallet: DiscoveredWallet | null = null;
let activeAccount: StandardAccount | null = null;

function rememberedWallet() {
  try { return localStorage.getItem(WALLET_HINT); } catch { return null; }
}

export async function getActiveWallet(): Promise<DiscoveredWallet | null> {
  if (activeWallet) return activeWallet;
  const preferred = rememberedWallet();
  startWalletDiscovery();
  if (!snapshot.some((entry) => entry.info.id === preferred)) await new Promise((resolve) => setTimeout(resolve, 450));
  activeWallet = snapshot.find((entry) => entry.info.id === preferred) ?? (snapshot.length === 1 ? snapshot[0] : null);
  return activeWallet;
}

/** Account the wallet exposes for `address`, connecting silently when needed. */
export async function getWalletAccount(entry: DiscoveredWallet, address?: string): Promise<StandardAccount | null> {
  const pick = (accounts: readonly StandardAccount[]) =>
    accounts.find((account) => !address || account.address === address) ?? null;
  if (activeAccount && activeWallet === entry && (!address || activeAccount.address === address)) return activeAccount;
  let account = pick(entry.wallet.accounts ?? []);
  if (!account) {
    const result = await entry.wallet.features["standard:connect"]!.connect({ silent: true }).catch(() => null);
    account = pick(result?.accounts ?? []);
  }
  return account;
}

export class WalletLoginError extends Error {
  constructor(readonly stage: "connect" | "network" | "nonce" | "sign" | "sync", message: string) {
    super(message);
    this.name = "WalletLoginError";
  }
}

export function isUserRejection(error: unknown): boolean {
  const e = error as { code?: number; name?: string; message?: string; cause?: { code?: number } };
  return e?.code === 4001 || e?.cause?.code === 4001 || e?.name === "WalletSignMessageError" && /reject/i.test(String(e?.message))
    || /user rejected|user denied|rejected the request|declined/i.test(String(e?.message ?? ""));
}

async function walletStep<T>(stage: "connect" | "network" | "sign", work: () => Promise<T>, cancelled: string, failed: string) {
  try { return await work(); }
  catch (error) { throw new WalletLoginError(stage, isUserRejection(error) ? cancelled : failed); }
}

async function authResponse(stage: "nonce" | "sync", path: string, options?: RequestInit) {
  const fallback = stage === "nonce" ? "Server is not reachable. Please try again." : "The server declined this sign-in. Request a fresh wallet challenge.";
  const response = await fetch(path, { ...options, credentials: "include" });
  if (!response.ok) throw new WalletLoginError(stage, apiErrorMessage(await response.json().catch(() => null)) ?? fallback);
  return response.json();
}

/** Signs `message` with the wallet; returns the base58 signature. */
export async function signWalletMessage(entry: DiscoveredWallet, account: StandardAccount, message: string): Promise<string> {
  const [result] = await entry.wallet.features["solana:signMessage"]!.signMessage({ account, message: new TextEncoder().encode(message) });
  return bs58.encode(result.signature);
}

export async function signInWithWallet(entry: DiscoveredWallet): Promise<{ address: string; user: unknown }> {
  const account = await walletStep("connect", async () => {
    const { accounts } = await entry.wallet.features["standard:connect"]!.connect();
    if (!accounts[0]) throw new Error("No account");
    return accounts[0];
  }, "Connection was cancelled in the wallet.", "Could not connect to the wallet.");
  const chain = await getChainConfig();
  const challenge = await authResponse("nonce", "/api/auth/nonce");
  const issuedAt = new Date();
  const message = createSignInMessage({
    domain: location.host,
    address: account.address,
    statement: challenge.statement || SIGN_IN_STATEMENT,
    uri: location.origin,
    version: "1",
    chainId: challenge.chain_id || chain.cluster,
    nonce: challenge.nonce,
    issuedAt: issuedAt.toISOString(),
    expirationTime: new Date(issuedAt.getTime() + 600_000).toISOString(),
  });
  const signature = await walletStep("sign", () => signWalletMessage(entry, account, message),
    "Signature was cancelled in the wallet.", "The wallet could not sign the message.");
  const user = await authResponse("sync", "/api/auth/wallet/sync", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ walletAddress: account.address, signature, message }),
  });
  activeWallet = entry;
  activeAccount = account;
  try { localStorage.setItem(WALLET_HINT, entry.info.id); } catch { /* Optional wallet hint. */ }
  return { user, address: account.address };
}

export async function disconnectWallet() {
  const previous = activeWallet;
  activeWallet = null;
  activeAccount = null;
  await previous?.wallet.features["standard:disconnect"]?.disconnect().catch(() => undefined);
}

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{86,88}$/;

export function explorerTxUrlFrom(chain: ChainConfig | null | undefined, signature: string | null | undefined): string | null {
  if (!chain?.explorer_url || !signature || !SIGNATURE.test(signature)) return null;
  const base = chain.explorer_url.replace(/\/+$/, "");
  const query = chain.cluster === "mainnet" ? "" : chain.cluster === "devnet" ? "?cluster=devnet"
    : `?cluster=custom&customUrl=${encodeURIComponent(chain.rpc_url)}`;
  return `${base}/tx/${signature}${query}`;
}

/** Wallets offered as install links when none is detected. */
export const SUGGESTED_WALLETS = [
  { name: "Phantom", url: "https://phantom.com/download" },
  { name: "Solflare", url: "https://solflare.com/download" },
  { name: "Backpack", url: "https://backpack.app/download" },
] as const;
