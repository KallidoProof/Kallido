import { CheckCircle2, Clock, XCircle } from "lucide-react";
import { StatusIndicator } from "@/components/status-indicator";

export const TRACK_RECORD_LEVEL_STYLES: Record<string, { badge: string }> = {
  Exemplary:  { badge: "pv-tag pv-tag--fill" },
  Proven:   { badge: "pv-tag pv-tag--ok" },
  Established:    { badge: "pv-tag pv-tag--accent" },
  New:  { badge: "pv-tag text-[var(--pv-ink-mid)]" },
};

const DOMAIN_STYLES: Record<string, { color: string; label: string }> = {
  healthcare: { color: "ledger-tag ledger-tag--failed", label: "Healthcare" },
  finance:    { color: "ledger-tag ledger-tag--pending", label: "Finance" },
  legal:      { color: "ledger-tag ledger-tag--underconfident", label: "Legal" },
  security:   { color: "ledger-tag ledger-tag--warning", label: "Security" },
  research:   { color: "ledger-tag ledger-tag--active", label: "Research" },
  other:      { color: "ledger-tag", label: "Other" },
};

export function StatusIcon({ status }: { status: string | null }) {
  const tone = status === "confirmed" ? "verified" : status === "failed" ? "failed" : "pending";
  const Icon = { verified: CheckCircle2, failed: XCircle, pending: Clock }[tone];
  return <StatusIndicator status={tone} role="img" aria-label={`Blockchain ${status ?? "pending"}`}>
    <Icon className="h-3.5 w-3.5" />
  </StatusIndicator>;
}

export function DomainBadge({ domain }: { domain: string }) {
  const style = DOMAIN_STYLES[domain] ?? DOMAIN_STYLES.other;
  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${style.color}`}>
      {style.label}
    </span>
  );
}
