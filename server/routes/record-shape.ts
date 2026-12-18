import type { anchors } from "@shared/schema";
import { getChainId, getChainName, getNetwork } from "../solana";
import { publicRecordStatus } from "../finality";
import { getTxExplorerUrl } from "../blockchain";
import { CANONICAL_PUBLIC_ORIGIN } from "../publicOrigin";
import { buildRecordRef } from "./helpers";

type RecordRow = Pick<typeof anchors.$inferSelect,
  "id" | "hash" | "name" | "chainStatus" | "finalizedAt" | "txHash">;
export type RecordDetailRow = RecordRow & Pick<typeof anchors.$inferSelect, "author" | "createdAt" | "metadata">;

export function currentChain() {
  return { id: getChainId(), name: getChainName(), cluster: getNetwork() };
}

export function toPublicRecord(row: RecordRow, chain = currentChain()) {
  const status = publicRecordStatus(row);
  const ref = buildRecordRef(chain.cluster, row.txHash);
  return {
    record_id: row.id,
    ...(ref ? { record_ref: ref } : {}),
    status,
    hash: row.hash,
    name: row.name,
    record_url: `${CANONICAL_PUBLIC_ORIGIN}/record/${row.id}`,
    chain: {
      id: chain.id,
      name: chain.name,
      cluster: chain.cluster,
      tx: ref ? row.txHash : null,
      explorer_url: getTxExplorerUrl(ref ? row.txHash : null),
      status,
    },
  };
}

export function toRecordDetail(row: RecordDetailRow) {
  return {
    ...toPublicRecord(row),
    anchored_at: row.createdAt?.toISOString() ?? null,
    author: row.author,
    metadata: row.metadata,
  };
}

export function toWriteResult(
  row: RecordRow,
  existing: boolean,
  trial?: { limit: number; left: number },
  webhook?: { url: string; secret: string },
) {
  return {
    ...toPublicRecord(row),
    ...(trial ? { trial: { limit: trial.limit, used: trial.limit - trial.left, left: trial.left } } : {}),
    existing,
    ...(!existing && webhook ? { webhook } : {}),
  };
}
