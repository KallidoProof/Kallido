import { readFile } from "fs/promises";
import { createHash } from "crypto";

function sha256(input: Uint8Array | string): string {
  return createHash("sha256").update(input).digest("hex");
}

export const hashString = (value: string): string => sha256(value);
export const hashBuffer = (bytes: Uint8Array): string => sha256(bytes);

export async function hashFile(path: string): Promise<string> {
  return hashBuffer(await readFile(path));
}
