export interface EligibleRecordLabelInput {
  id: string;
  name: string | null;
  confidence_level: string | number;
  created_at: string | null;
}

export function buildRecordOptionLabel(p: EligibleRecordLabelInput): string {
  const dateStr = p.created_at
    ? new Date(p.created_at).toISOString().slice(0, 10)
    : "";
  const label = p.name
    ? `${p.name} — confidence: ${p.confidence_level}`
    : `${p.id.slice(0, 12)}… — confidence: ${p.confidence_level}`;
  return dateStr ? `${label} · ${dateStr}` : label;
}
