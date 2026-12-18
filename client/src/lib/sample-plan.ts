/** The plan used in the illustrations. Both digests are the real SHA-256 of the JSON shown next to them. */
export const SAMPLE_PLAN = [
  ["intent", "pay invoice #118"],
  ["limits", "up to 2,000 USDC"],
  ["rationale", "matches order 118"],
] as const;

/** sha256({"intent":"pay invoice #118","limits":"up to 2,000 USDC","rationale":"matches order 118"}) */
export const SAMPLE_HASH = "3f2986dc10a54fbb6ea01e690a43ec755111cc893e67c7e3b0df12c8e8ef34ea";
/** The same plan after "2,000" is edited to "20,000". */
export const SAMPLE_EDITED_HASH = "1128811b9e9f9ed099ccc4625c4b7db8774d61c0cb07177979444fc5ba30d1e7";
/** sha256({"outcome":"sent 1,200 USDC","intent":"<SAMPLE_HASH>"}) */
export const SAMPLE_OUTCOME_HASH = "39e08455f4d5523b7ef61362a86ad3010ac23b5afd7a408aeb7a8e167757ac52";

export const shortHash = (hash: string) => `${hash.slice(0, 4)}…${hash.slice(-4)}`;
