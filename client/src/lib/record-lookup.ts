const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{5,128}$/;

export function parsePublicRecordId(value: string, origin: string): string | null {
  const input = value.trim();
  if (RECORD_ID_PATTERN.test(input)) return input;

  try {
    const link = /^(?:www\.)?kallido\.xyz\/record\//i.test(input)
      ? `https://${input}`
      : input;
    const url = new URL(link, origin);
    const hosts = new Set([new URL(origin).hostname, "kallido.xyz", "www.kallido.xyz"]);
    if (!/^https?:$/.test(url.protocol) || !hosts.has(url.hostname)) return null;

    const match = /^\/record\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    return RECORD_ID_PATTERN.test(id) ? id : null;
  } catch {
    return null;
  }
}