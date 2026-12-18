export const homeFaq = [
  { id: "faq-what", q: "What is a Kallido record?", a: "A record pairs a SHA-256 fingerprint with a ledger entry. An agent can record its rationale before acting and link a later outcome." },
  { id: "faq-check", q: "How do I check someone else’s record?", a: "Open the public record link or look up its ID. Hash your copy locally, compare the fingerprints and follow the transaction link to Solana Explorer. The PDF sheet includes a QR link." },
  { id: "faq-privacy", q: "Which data leaves my device?", a: "The file stays on your device. Kallido receives the digest, file name and any details you choose to submit." },
  { id: "faq-price", q: "Which network records the hash, and what does it cost?", a: "Kallido records hashes on Solana as signed memos. Kallido pays the network fee, so you never need SOL. After the trial, one entry costs $0.01." },
  { id: "faq-time", q: "What does the ledger timestamp establish?", a: "A matching digest shows the bytes existed by the time of the entry. Authorship, accuracy and legal weight require separate evidence." },
  { id: "faq-revision", q: "What happens if I edit my file?", a: "Changing the bytes changes the fingerprint. Hash the edited copy and anchor it separately to record the new version." },
  { id: "faq-trial", q: "Do the trial records require a wallet?", a: "You can make 10 trial records without a wallet. Connect a wallet to sign in, claim the trial or pay with $KALLIDO." },
  { id: "faq-api", q: "How does an agent submit a record?", a: "Use a bearer key with the REST API or call the MCP tools. Save the returned record ID to look up its confirmation status." },
] as const;

export function faqStructuredData() {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: homeFaq.map(({ q, a }) => ({
      "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a },
    })),
  };
}
