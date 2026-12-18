// Raw SQL through Drizzle returns `timestamp` columns as strings without a zone.
// The columns hold UTC, so the API always reports them as ISO-8601 with `Z`.
export function utcIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  const zoned = /(?:[zZ]|[+-]\d\d(?::?\d\d)?)$/.test(text);
  return new Date(zoned ? text : text.replace(" ", "T") + "Z").toISOString();
}

export function utcRows<T extends Record<string, unknown>>(rows: T[], keys: string[]): T[] {
  return rows.map((row) => {
    const copy: Record<string, unknown> = { ...row };
    for (const key of keys) if (key in copy) copy[key] = utcIso(copy[key]);
    return copy as T;
  });
}
