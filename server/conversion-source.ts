const blocked = [
  /^(?:sk_|pk_|0x|acct|account|user|customer|wallet|api[-_]?key|token|secret|session|auth)/i,
  /(?:^|[-_])(?:credential|password|secret|token|account|wallet|email|api[-_]?key)(?:[-_]|$)/i,
  /[a-f0-9]{32,}/i,
  /\d{12,}/,
];

export function safeConversionSource(value: unknown): string | null {
  const name = typeof value === "string" ? value.trim() : "";
  if (!/^[a-z][a-z0-9_-]{0,63}$/i.test(name)) return null;
  return blocked.some(pattern => pattern.test(name)) ? null : name;
}
