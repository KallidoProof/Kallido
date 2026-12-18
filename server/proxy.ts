export function trustedProxyHops(): number {
  const raw = process.env.TRUST_PROXY_HOPS ?? "1";
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error("TRUST_PROXY_HOPS must be a nonnegative integer");
  return Number(raw);
}
