import crypto from "crypto";

export interface AlignmentAnchorInput {
  intent: string;
  context: string;
  decision: string;
  actor?: string;
  ownerIdent: string;
}

export interface AlignmentAnchorResult {
  payload: Record<string, string>;
  payloadJson: string;
  anchor: string;
  effectiveWho: string;
}

export function buildAlignmentAnchor(input: AlignmentAnchorInput): AlignmentAnchorResult {
  const effectiveWho = input.actor || input.ownerIdent;
  const payload: Record<string, string> = {
    type: "alignment_check",
    role: "intent",
    intent: input.intent,
    context: input.context,
    decision: input.decision,
    actor: effectiveWho,
    owner: input.ownerIdent,
  };
  const payloadJson = JSON.stringify(payload, Object.keys(payload).sort());
  const anchor = crypto.createHash("sha256").update(payloadJson).digest("hex");
  return { payload, payloadJson, anchor, effectiveWho };
}
