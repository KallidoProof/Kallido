export function getSafeRedirectTo(path?: string, origin?: string): string {
  const fallback = "/dashboard";
  if (!path || !/^\/(?!\/)/.test(path)) return fallback;
  try {
    const base = origin ?? globalThis.location?.origin ?? "http://localhost";
    const destination = new URL(path, base);
    return destination.origin === base
      ? destination.pathname + destination.search + destination.hash
      : fallback;
  } catch {
    return fallback;
  }
}
