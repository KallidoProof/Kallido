const readSize = 4 * 1024 * 1024;

export async function hashFile(file: File, onRead?: (percent: number) => void): Promise<string> {
  if (file.size <= readSize) {
    const bytes = await file.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  const { sha256 } = await import("@noble/hashes/sha256");
  const digest = sha256.create();
  for (let offset = 0; offset < file.size; offset += readSize) {
    const end = Math.min(file.size, offset + readSize);
    const chunk = await file.slice(offset, end).arrayBuffer();
    digest.update(new Uint8Array(chunk));
    onRead?.(Math.floor(100 * end / file.size));
  }
  return Array.from(digest.digest(), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function formatHash(hash: string, length: number = 16): string {
  if (hash.length <= length) return hash;
  const left = Math.floor(length / 2);
  return [hash.slice(0, left), hash.slice(left - length)].join("...");
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
