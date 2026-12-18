export const SHORTLIST_KEY = "kallido_compare_shortlist";

export const SHORTLIST_MAX = 6;

export function toggleWallet(prev: Set<string>, wallet: string): Set<string> {
  const next = new Set(prev);
  if (next.has(wallet)) {
    next.delete(wallet);
  } else if (next.size < SHORTLIST_MAX) {
    next.add(wallet);
  }
  return next;
}

export const SHORTLIST_BAR_MIN = 1;

export const SHORTLIST_COMPARE_MIN = 2;

export function shouldShowCompareBar(selectedWallets: Set<string>): boolean {
  return selectedWallets.size >= SHORTLIST_BAR_MIN;
}

export function isCompareEnabled(selectedWallets: Set<string>): boolean {
  return selectedWallets.size >= SHORTLIST_COMPARE_MIN;
}

export function readShortlist(
  storage: Pick<Storage, "getItem"> = sessionStorage,
): Set<string> {
  try {
    const entries: unknown = JSON.parse(storage.getItem(SHORTLIST_KEY) ?? "[]");
    if (Array.isArray(entries)) return new Set(entries.filter((value): value is string => typeof value === "string").slice(0, SHORTLIST_MAX));
  } catch {
    // Invalid tab storage starts an empty selection.
  }
  return new Set();
}

export function writeShortlist(
  wallets: Set<string>,
  storage: Pick<Storage, "setItem"> = sessionStorage,
): void {
  try {
    storage.setItem(SHORTLIST_KEY, JSON.stringify(Array.from(wallets)));
  } catch {}
}

export function clearShortlist(
  storage: Pick<Storage, "removeItem"> = sessionStorage,
): void {
  try {
    storage.removeItem(SHORTLIST_KEY);
  } catch {}
}
