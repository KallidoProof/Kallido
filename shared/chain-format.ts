/** Formats of Solana identifiers, shared by the server, the site and SQL filters. */
export const BASE58_CLASS = "[1-9A-HJ-NP-Za-km-z]";

/** Account address: 32 bytes, base58 (32–44 characters). */
export const ADDRESS_PATTERN = `^${BASE58_CLASS}{32,44}$`;
export const ADDRESS_RE = new RegExp(ADDRESS_PATTERN);

/** Transaction signature: 64 bytes, base58 (86–88 characters). */
export const SIGNATURE_PATTERN = `^${BASE58_CLASS}{86,88}$`;
export const SIGNATURE_RE = new RegExp(SIGNATURE_PATTERN);

export const isAddressText = (value: unknown): value is string => typeof value === "string" && ADDRESS_RE.test(value);
export const isSignatureText = (value: unknown): value is string => typeof value === "string" && SIGNATURE_RE.test(value);

/** record_ref = kdr1:<cluster>:<signature> */
export const RECORD_REF_PATTERN = `^kdr1:(mainnet|devnet|localnet):${BASE58_CLASS}{86,88}$`;

export function shortAddress(value: string, head = 4, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}
