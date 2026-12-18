import { ADDRESS_RE, SIGNATURE_RE } from "@shared/chain-format";

export const EXPLORER_MAX_LIMIT = 50;
export const EXPLORER_DEFAULT_LIMIT = 25;
export const EXPLORER_STATUSES = ["all", "final", "pending", "failed"] as const;
export type ExplorerStatus = (typeof EXPLORER_STATUSES)[number];

const DIGEST = /^[0-9a-f]{64}$/i;
const TX_HASH = SIGNATURE_RE;
const WALLET = ADDRESS_RE;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;

export type ExplorerCursor = { t: string; id: string };
export type ExplorerQuery = { kind: "hash" | "tx_hash" | "wallet" | "record_id"; value: string };

export function encodeExplorerCursor(cursor: ExplorerCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeExplorerCursor(raw: unknown): ExplorerCursor | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 200) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (parsed && typeof parsed.t === "string" && typeof parsed.id === "string" && PG_TIMESTAMP.test(parsed.t) && parsed.id.length > 0 && parsed.id.length <= 64) {
      return { t: parsed.t, id: parsed.id };
    }
  } catch {
  }
  return null;
}

export function classifyExplorerQuery(q: string): ExplorerQuery | null {
  const value = q.trim();
  if (DIGEST.test(value)) return { kind: "hash", value: value.toLowerCase() };
  if (TX_HASH.test(value)) return { kind: "tx_hash", value };
  if (WALLET.test(value)) return { kind: "wallet", value };
  if (UUID.test(value)) return { kind: "record_id", value: value.toLowerCase() };
  return null;
}

export function parseExplorerLimit(raw: unknown): number {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), EXPLORER_MAX_LIMIT) : EXPLORER_DEFAULT_LIMIT;
}

export function isExplorerStatus(value: unknown): value is ExplorerStatus {
  return typeof value === "string" && (EXPLORER_STATUSES as readonly string[]).includes(value);
}

export function explorerChannel(authMethod: string | null): "api" | "x402" | "acp" | "web" {
  if (authMethod === "api_key") return "api";
  if (authMethod === "x402") return "x402";
  if (authMethod === "commerce") return "acp";
  return "web";
}
