import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PvIcon } from "./icons";
import type { TimelineEvent } from "./profile-model";

function timelineRow(event: TimelineEvent) {
  const audit = event.event_type === "audit";
  const fields: string[] = audit && Array.isArray(event.metadata?.inputs_manifest?.fields) ? event.metadata.inputs_manifest.fields : [];
  const labels = fields.slice(0, 5);
  if (fields.length > 5) labels.push(`+${fields.length - 5} more`);
  if (event.model_hash) labels.push(`model: ${event.model_hash.slice(0, 12)}...`);
  if (event.strategy_hash) labels.push(`strategy: ${event.strategy_hash.slice(0, 12)}...`);
  if (event.version_number) labels.push(`v${event.version_number}`);
  const kind = { audit: "Audit", metadata_record: "Metadata", record: "Record" }[event.event_type];
  return { ...event, kind, labels, description: audit ? event.action_description : null };
}

export function AuditTimeline({ timeline }: { timeline?: { events: TimelineEvent[]; total: number } }) {
  const [expanded, setExpanded] = useState(false);
  const rows = timeline?.events ?? [];
  const visible = expanded ? rows : rows.slice(0, 5);
  return <Card>
    <CardHeader><CardTitle className="flex items-center justify-between text-base">
      Audit Timeline
      <button type="button" className="pv-sq" aria-label={expanded ? "Collapse audit timeline" : "Expand audit timeline"}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "−" : "+"}</button>
    </CardTitle></CardHeader>
    <CardContent>
      {!rows.length && <p>{timeline ? "No final records yet." : "Loading timeline..."}</p>}
      <ol className="divide-y">{visible.map(timelineRow).map(row => <li key={row.id} className="py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="pv-tag"><span className="zo-t">{row.kind}</span></span><strong>{row.name}</strong>
          <time className="ml-auto text-xs" dateTime={row.created_at}>{formatDistanceToNow(new Date(row.created_at), { addSuffix: true })}</time>
          {row.tx_hash && <a className="pv-sq" href={`/record/${row.id}`} aria-label={row.kind === "Audit" ? "Open audit record" : "Open record"} target="_blank" rel="noopener noreferrer"><PvIcon name="external" /></a>}
        </div>
        {row.description && <p className="text-sm">{row.description}</p>}
        {!!row.labels.length && <div className="flex flex-wrap gap-2">{row.labels.map((label, index) => <code key={index}>{label}</code>)}</div>}
      </li>)}</ol>
      {!expanded && rows.length > 5 && <p>+{rows.length - 5} more</p>}
      {expanded && timeline && timeline.total > rows.length && <p>Showing {rows.length} of {timeline.total} events</p>}
    </CardContent>
  </Card>;
}
