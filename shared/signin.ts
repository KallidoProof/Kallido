/**
 * Sign In With Solana message (CAIP-122 text form, as used by Phantom, Solflare and Backpack).
 * The same builder and parser run in the browser, on the server and in tests.
 */
export interface SignInFields {
  domain: string;
  address: string;
  statement?: string;
  uri: string;
  version: "1";
  chainId: string;
  nonce: string;
  issuedAt: string;
  expirationTime?: string;
  notBefore?: string;
}

export function createSignInMessage(fields: SignInFields): string {
  const lines = [
    `${fields.domain} wants you to sign in with your Solana account:`,
    fields.address,
  ];
  if (fields.statement) lines.push("", fields.statement);
  lines.push(
    "",
    `URI: ${fields.uri}`,
    `Version: ${fields.version}`,
    `Chain ID: ${fields.chainId}`,
    `Nonce: ${fields.nonce}`,
    `Issued At: ${fields.issuedAt}`,
  );
  if (fields.expirationTime) lines.push(`Expiration Time: ${fields.expirationTime}`);
  if (fields.notBefore) lines.push(`Not Before: ${fields.notBefore}`);
  return lines.join("\n");
}

const FIELD_KEYS: Record<string, keyof SignInFields> = {
  "URI": "uri",
  "Version": "version",
  "Chain ID": "chainId",
  "Nonce": "nonce",
  "Issued At": "issuedAt",
  "Expiration Time": "expirationTime",
  "Not Before": "notBefore",
};

export function parseSignInMessage(message: string): Partial<SignInFields> | null {
  const lines = message.split("\n");
  const header = /^(\S+) wants you to sign in with your Solana account:$/.exec(lines[0] ?? "");
  if (!header || !lines[1]) return null;
  const out: Partial<SignInFields> = { domain: header[1], address: lines[1].trim() };
  let i = 2;
  if (lines[i] === "" && lines[i + 1] !== undefined && !lines[i + 1].includes(": ")) {
    out.statement = lines[i + 1];
    i += 2;
  }
  if (lines[i] !== "") return null;
  for (const line of lines.slice(i + 1)) {
    const at = line.indexOf(": ");
    if (at < 0) return null;
    const key = FIELD_KEYS[line.slice(0, at)];
    if (!key || out[key] !== undefined) return null;
    (out as Record<string, string>)[key] = line.slice(at + 2);
  }
  return out;
}

/** Chain ID labels used in the message ("mainnet", "devnet", "localnet"). */
export const SIGN_IN_STATEMENT = "Sign in to Kallido";
