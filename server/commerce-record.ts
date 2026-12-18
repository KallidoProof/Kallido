import type { CommerceCheckout } from "@shared/schema";

type RecordTerms = Pick<CommerceCheckout, "userId" | "agentId" | "hash" | "name" | "author" | "metadata">;

export function checkoutRecord(checkout: RecordTerms & { quote: { execution: { amount_base_units: string } } }, transfer: string) {
  const { userId, agentId, hash, name, author, metadata } = checkout;
  if (!userId) throw new Error("Checkout has no account");
  return {
    userId, agentId, hash, name, author, metadata,
    mimeType: name.split(".").pop(),
    chainStatus: "pending",
    authMethod: "commerce",
    paymentTxHash: checkout.quote.execution.amount_base_units === "0" ? null : transfer,
  };
}
