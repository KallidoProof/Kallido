declare module "crypto" {
  interface Sha256 {
    update(bytes: string | Uint8Array): Sha256;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: "sha256"): Sha256;
}

declare module "path" {
  export function basename(path: string): string;
}

declare module "fs/promises" {
  export function readFile(path: string): Promise<Uint8Array>;
}
