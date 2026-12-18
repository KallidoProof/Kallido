const categories = ["trading", "data", "content", "code", "research", "assistant", "healthcare", "finance", "legal", "security", "other"];
export const CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  categories.map(key => [key, key[0].toUpperCase() + key.slice(1)]),
);

export const gradeClasses: Record<string, string> = {
  New: "pv-tag text-[var(--pv-ink-mid)]", Established: "pv-tag pv-tag--accent",
  Proven: "pv-tag pv-tag--ok", Exemplary: "pv-tag pv-tag--fill",
};

export type IssuedEndorsement = Record<"id" | "subject_wallet" | "endorser_name" | "domain"
  | "framework" | "title" | "status" | "created_at", string>
  & Record<"description" | "expires_at" | "revoked_at", string | null>;
