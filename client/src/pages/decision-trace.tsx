import { apiErrorMessage } from "@/lib/api-error";
import { useChainConfig } from "@/hooks/useChainConfig";
import { explorerTxUrlFrom } from "@/lib/solanaWallet";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams } from "wouter";
import { useState, type ReactNode } from "react";
import { apiRequest } from "@/lib/queryClient";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon, type PvIconName } from "@/components/pv/icons";
import { formatUtc, RecordLoading } from "@/components/pv/record";
import "@/styles/trace.css";

type Tone = "ok" | "warn" | "bad" | "mute";

function CopyInline({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="ir-copy"
      onClick={() => {
        navigator.clipboard.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      title={label ? `Copy ${label}` : "Copy"}
      aria-label={label ? `Copy ${label}` : "Copy"}
    >
      <PvIcon name={copied ? "check" : "copy"} />
    </button>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="pv-btn pv-btn--line pv-btn--sm"
      onClick={() => {
        navigator.clipboard.writeText(text).catch(() => {});
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    >
      <PvIcon name={copied ? "check" : "external"} />
      <span className="zo-t">{copied ? "Copied!" : label}</span>
    </button>
  );
}

const CHECK_EXPLANATIONS: Record<string, string> = {
  "actor": "Identifies the wallet associated with the public agent profile.",
  "when": "Compares the slots of the intent and outcome anchors on Solana. The intent must come first.",
  "intent_anchored": "Checks for an intent record that commits to the plan and its stated rationale. Private reasoning can stay with the agent.",
  "outcome_anchored": "Checks for an anchored outcome linked to this decision.",
  "session_anchored": "Looks for a session seal with details about the surrounding run.",
  "all_confirmed": "Checks that every transaction in this trace is finalized on Solana.",
};

type CheckRowProps = {
  pass: boolean | null;
  label: string;
  tooltip?: string;
};

function CheckRow({ pass, label, tooltip }: CheckRowProps) {
  if (pass === null) return null;
  return (
    <div className={`ir-check ${pass ? "ir-check--ok" : "ir-check--bad"}`}>
      <span className="ir-check__mark" aria-hidden="true"><PvIcon name={pass ? "check" : "close"} /></span>
      <span
        className="ir-check__l"
      >
        {label}
      </span>
      <span className="rc-sr">{pass ? "passed" : "failed"}</span>
      {tooltip && (
        <TooltipProvider delayDuration={200}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" className="ir-info" aria-label={`About: ${label}`}>i</button>
            </TooltipTrigger>
            <TooltipContent side="left" className="max-w-xs text-xs">
              {tooltip}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </div>
  );
}

function RoleBadge({ role, isContested }: { role: string; isContested?: boolean }) {
  const config: Record<string, { label: string; cls: string }> = {
    intent: { label: "Intent record", cls: "pv-tag pv-tag--accent" },
    outcome: { label: "Outcome record", cls: "pv-tag pv-tag--ink" },
    session_seal: { label: "Session seal", cls: "pv-tag pv-tag--q" },
    contested: { label: "CONTESTED", cls: "pv-tag pv-tag--warn" },
  };
  const c = config[role] || { label: role, cls: "pv-tag pv-tag--q" };
  return (
    <div className="ir-tags">
      <span className={c.cls}>
        <span className="zo-t">{c.label}</span>
      </span>
      {isContested && (
        <span className="pv-tag pv-tag--warn" data-testid="badge-contested-record">
          <PvIcon name="incident" />
          <span className="zo-t">CONTESTED RECORD</span>
        </span>
      )}
    </div>
  );
}

function resolveVisualSeverity(
  verdict: any,
  verification: any,
): "clean" | "gap" | "reversed" | "incomplete" {
  if (!verdict) return "incomplete";
  if (verdict.status === "clean") return "clean";
  if (verdict.status === "anomaly") {
    if (verification?.intent_preceded_execution === false) return "reversed";
    return "gap";
  }
  return "incomplete";
}

const SEVERITY_TONE: Record<string, Tone> = { clean: "ok", gap: "warn", reversed: "bad", incomplete: "warn" };
const SEVERITY_ICON: Record<string, PvIconName> = { clean: "verify", gap: "search", reversed: "incident", incomplete: "clock" };

type VerdictBannerProps = {
  verdict: any;
  deltaSec: number | null;
  verification: any;
};

function VerdictBanner({ verdict, deltaSec, verification }: VerdictBannerProps) {
  if (!verdict) return null;

  const severity = resolveVisualSeverity(verdict, verification);
  const labels: Record<string, string> = {
    clean: verdict.label,
    gap: "Intent link missing",
    reversed: "Records out of order",
    incomplete: verdict.label,
  };
  const tone = SEVERITY_TONE[severity];

  return (
    <section className={`ir-verdict ir-tone--${tone}`}>
      <div className="ir-verdict__top">
        <span className="ir-verdict__icon" aria-hidden="true"><PvIcon name={SEVERITY_ICON[severity]} /></span>
        <div className="ir-verdict__main">
          <div className="ir-verdict__head">
            <h2 className="ir-verdict__t" data-testid="trace-verdict">
              {labels[severity]}
            </h2>
            <span className="pv-tag ir-tone-tag">
              <span className="zo-t">{verdict.checks_passed}/{verdict.checks_total} checks passed</span>
            </span>
            {deltaSec !== null && (
              <span className={`pv-tag ${deltaSec < 0 ? "pv-tag--bad" : "ir-tone-tag"}`}>
                <PvIcon name={deltaSec < 0 ? "incident" : "clock"} />
                <span className="zo-t">{deltaSec < 0 ? "Outcome recorded before intent" : `Time to outcome · ${formatDuration(deltaSec)}`}</span>
              </span>
            )}
          </div>
          <p className="ir-verdict__p">
            {severity === "gap"
              ? "The action has a record, but this trace could not find a linked intent. Review the session seal for related entries."
              : verdict.detail}
          </p>
        </div>
      </div>

      {severity === "gap" && (
        <div className="ir-verdict__more">
          <p className="ir-verdict__q">What does this mean?</p>
          <p>
            A result can lack an explicit reference to an earlier intent. Look for both record IDs in the session seal. The agent can share its plan while keeping its private reasoning local.
          </p>
        </div>
      )}
      {severity === "reversed" && (
        <div className="ir-verdict__more">
          <p className="ir-verdict__q">What does this mean?</p>
          <p>
            Solana places the outcome earlier than the intent. This pair cannot establish that the agent committed to the plan in advance.
          </p>
        </div>
      )}
    </section>
  );
}

function PlainSummaryBlock({
  data,
  deltaSec,
}: {
  data: any;
  deltaSec: number | null;
}) {
  const agentName = data.agent?.name || "Unknown Agent";
  const walletShort = data.agent?.wallet
    ? `${data.agent.wallet.slice(0, 6)}...${data.agent.wallet.slice(-4)}`
    : "";
  const whyEntry = (data.timeline || []).find((e: any) => e.role === "intent");
  const whenStr = whyEntry
    ? formatTimestamp(whyEntry.anchored_at)
    : null;

  const severity = resolveVisualSeverity(data?.verdict, data?.verification);

  const verdictPhrases: Record<string, string> = {
    clean: "Order checked · intent first.",
    gap: "No intent linked to this action.",
    reversed: "Order reversed · outcome first.",
    incomplete: "Incomplete trace · missing records or confirmations.",
  };

  return (
    <div className="ir-summary">
      <p>
        Agent <b>{agentName}</b>
        {walletShort && <span className="ir-summary__w"> ({walletShort})</span>}{" "}
        {whenStr ? (
          <>
            recorded its plan <b>(intent)</b> on{" "}
            <span className="ir-summary__m">{whenStr}</span>
          </>
        ) : (
          "submitted a record"
        )}
        {deltaSec !== null && deltaSec >= 0 ? (
          <>
            {" "}— <span className="ir-c-ok">{formatDuration(deltaSec)} before the outcome anchor</span>
            .
          </>
        ) : deltaSec !== null && deltaSec < 0 ? (
          <>
            . The outcome was anchored <span className="ir-c-bad">earlier than the intent.</span>
          </>
        ) : (
          "."
        )}{" "}
        <span className={`ir-c-${SEVERITY_TONE[severity]}`}>{verdictPhrases[severity] || verdictPhrases.incomplete}</span>
      </p>
    </div>
  );
}

function OrderAxis({ timeline, deltaSec }: { timeline: any[]; deltaSec: number | null }) {
  const why = timeline.find((e: any) => e.role === "intent");
  const what = timeline.find((e: any) => e.role === "outcome");
  if (!why && !what) return null;
  const reversed = deltaSec !== null && deltaSec < 0;
  const tone: Tone = deltaSec === null ? "mute" : reversed ? "bad" : "ok";
  const node = (role: "intent" | "outcome", entry: any) => (
    <div className={`ir-axis__node${entry ? "" : " is-missing"}`}>
      <span className="ir-axis__role">{role}</span>
      <span className="ir-axis__sub">{role === "intent" ? "Stated rationale" : "Result"}</span>
      <span className="ir-axis__time">{entry ? formatTimestamp(entry.anchored_at) : "Not found"}</span>
    </div>
  );
  const first = reversed ? ["outcome", what] as const : ["intent", why] as const;
  const second = reversed ? ["intent", why] as const : ["outcome", what] as const;
  return (
    <div className={`ir-axis ir-tone--${tone}`} aria-label="Ledger order of intent and outcome" role="figure">
      {node(first[0], first[1])}
      <div className="ir-axis__link" aria-hidden="true">
        <span className="ir-axis__delta">
          {deltaSec === null
            ? "Insufficient data"
            : reversed
            ? `Δ ${formatDuration(Math.abs(deltaSec))} · outcome first`
            : `Δ ${formatDuration(deltaSec)} · intent first`}
        </span>
        <span className="ir-axis__line" />
      </div>
      {node(second[0], second[1])}
    </div>
  );
}

function SummaryCell({ letter, title, children }: { letter: string; title: string; children: ReactNode }) {
  return (
    <div className="ir-w">
      <div className="ir-w__head">
        <span className="ir-w__l" aria-hidden="true"><span className="zo-t">{letter}</span></span>
        <span className="ir-w__t">{title}</span>
      </div>
      <div className="ir-w__b">{children}</div>
    </div>
  );
}

function WhenCard({ timeline }: { timeline: any[] }) {
  const whyEntry = timeline.find((e: any) => e.role === "intent");
  const whatEntry = timeline.find((e: any) => e.role === "outcome");
  const anchor = whyEntry || whatEntry;
  if (!anchor) return null;

  const d = new Date(anchor.anchored_at);
  const dateStr = d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const timeStr = d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });

  return (
    <SummaryCell letter="T" title="Time">
      <p className="ir-w__big">{dateStr}</p>
      <p className="ir-w__m">{timeStr} UTC</p>
      <p className="ir-w__s">On-chain timestamp · Solana</p>
    </SummaryCell>
  );
}

function AnchorInterval({ seconds, ordered }: { seconds: number | null; ordered?: boolean }) {
  const title = ordered === undefined || ordered === null ? "Order unconfirmed"
    : ordered ? "Intent first" : "Outcome first";
  return (
    <SummaryCell letter="⇢" title="Anchor interval">
      <p className="ir-w__big">{seconds === null ? "Unavailable" : formatDuration(Math.abs(seconds))}</p>
      <p className="ir-w__s">{seconds === null ? "Both timestamps are needed." : "Time between the intent and outcome anchors."}</p>
      <span className={`pv-tag ${ordered === false ? "pv-tag--bad" : ordered ? "pv-tag--ok" : ""}`}><span className="zo-t">{title}</span></span>
    </SummaryCell>
  );
}

function TrackRecordCard({ trust: trackRecord, agent }: { trust: any; agent: any }) {
  if (!trackRecord) return null;

  return (
    <SummaryCell letter="★" title="Track Record">
      <div className="ir-w__row">
        <span className="pv-stat ir-w__score" data-testid="text-record-score">{trackRecord.score}</span>
        <span className={`pv-tag ${trackRecord.grade === "Exemplary" ? "pv-tag--fill" : trackRecord.grade === "Proven" ? "pv-tag--ok" : trackRecord.grade === "Established" ? "pv-tag--accent" : ""}`} data-testid="text-grade">
          <span className="zo-t">{trackRecord.grade}</span>
        </span>
      </div>
      <dl className="ir-w__kv">
        <div><dt>Total records</dt><dd>{trackRecord.record_total}</dd></div>
        <div><dt>Active weeks in 12</dt><dd>{trackRecord.active_weeks_12}w</dd></div>
        {trackRecord.incident_penalty < 0 && (
          <div className="ir-c-warn"><dt>Incident deductions</dt><dd>{trackRecord.incident_penalty}</dd></div>
        )}
        {(trackRecord.incidents.minor > 0 || trackRecord.incidents.major > 0) && (
          <div className="ir-c-warn"><dt>Flags</dt><dd>{trackRecord.incidents.minor} minor / {trackRecord.incidents.major} major</dd></div>
        )}
      </dl>
      <a href={`/agent/${agent.wallet || ""}`} className="pv-lk ir-w__link">
        View full profile →
      </a>
    </SummaryCell>
  );
}

function HashLine({ label, value, copyLabel, testId }: { label: string; value: string; copyLabel: string; testId?: string }) {
  return (
    <div className="ir-line">
      <span className="ir-line__k">{label}</span>
      <span className="ir-line__v" data-testid={testId}>{value}</span>
      <CopyInline text={value} label={copyLabel} />
    </div>
  );
}

function TimelineEntry({
  entry,
  isContested,
}: {
  entry: any;
  isContested: boolean;
}) {
  const meta = entry.metadata || {};
  const isWhy = entry.role === "intent";
  const isWhat = entry.role === "outcome";
  const hasEntries = (value: unknown) => Array.isArray(value) && value.length > 0;
  const decisionChain = hasEntries(meta.decision_chain);
  const rulesApplied = hasEntries(meta.rules_applied);
  const nodeIcon: PvIconName = isWhy ? "decision" : isWhat ? "act" : "hash";

  return (
    <li className={`ir-tl__i${isContested ? " is-contested" : ""}${isWhy ? " is-why" : isWhat ? " is-what" : ""}`}>
      <span className="ir-tl__node" aria-hidden="true"><PvIcon name={nodeIcon} /></span>
      <article className="ir-entry">
        <div className="ir-entry__head">
          <RoleBadge role={entry.role} isContested={isContested} />
          <div className="ir-tags ir-entry__status">
            <span className="pv-tag pv-tag--q"><span className="zo-t">{entry.action_type}</span></span>
            {entry.status === "final" ? (
              <span className="pv-tag pv-tag--ok"><span className="zo-t">confirmed</span></span>
            ) : entry.status === "not_found" ? (
              <span className="pv-tag pv-tag--bad" title="Solana returned no transaction for this signature.">
                <span className="zo-t">not on-chain</span>
              </span>
            ) : entry.status === "failed" ? (
              <span className="pv-tag pv-tag--bad" title="The transaction failed on Solana.">
                <span className="zo-t">tx failed</span>
              </span>
            ) : (
              <span className="pv-tag pv-tag--warn"><span className="zo-t">{entry.status || "pending"}</span></span>
            )}
          </div>
        </div>

        {isWhy && (
          <p className="ir-entry__lede">
            Earlier record for the plan and its stated rationale. Check the transaction time against the action.
          </p>
        )}
        {isWhat && (
          <p className="ir-entry__lede">
            Outcome record for the reported result. Compare its fingerprint with the original output.
          </p>
        )}

        <div className="ir-entry__body">
          {meta.target_author && (
            <p className="ir-entry__target">
              <span className="ir-line__k">Target:</span>{" "}
              <b>{meta.target_author}</b>
            </p>
          )}

          {meta.content_preview && (
            <blockquote className="ir-quote">
              "{meta.content_preview}"
            </blockquote>
          )}

          {decisionChain && (
            <div>
              <p className="ir-k">Stated rationale</p>
              <ol className="ir-steps">
                {meta.decision_chain.map((step: string, i: number) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            </div>
          )}

          {rulesApplied && (
            <div>
              <p className="ir-k">Rules Applied</p>
              <div className="ir-tags" style={{ marginTop: 8 }}>
                {meta.rules_applied.map((rule: string, i: number) => (
                  <span key={i} className="pv-tag pv-tag--q"><span className="zo-t">{rule}</span></span>
                ))}
              </div>
            </div>
          )}

          <div className="ir-lines">
            <div className="ir-line">
              <span className="ir-line__k">Anchored</span>
              <span className="ir-line__v" data-testid="text-anchored-at">{formatTimestamp(entry.anchored_at)}</span>
            </div>
            <HashLine label="Hash:" value={entry.hash} copyLabel="hash" testId="text-file-hash" />
            {entry.tx && (
              <div className="ir-line">
                <span className="ir-line__k">Tx:</span>
                <a href={entry.explorer_url} target="_blank" rel="noopener noreferrer" className="ir-line__v ir-line__a">
                  {entry.tx.slice(0, 16)}...
                </a>
                <PvIcon name="external" className="ir-line__ic" />
              </div>
            )}
            {meta.prompt_hash && <HashLine label="Prompt hash:" value={meta.prompt_hash} copyLabel="prompt hash" />}
            {meta.content_hash && <HashLine label="Content hash:" value={meta.content_hash} copyLabel="content hash" />}
            {meta.trigger_content_hash && <HashLine label="Trigger hash:" value={meta.trigger_content_hash} copyLabel="trigger hash" />}
          </div>

          <a href={entry.record_url} target="_blank" rel="noopener noreferrer" className="pv-lk ir-entry__verify">
            Verify independently →
          </a>
        </div>
      </article>
    </li>
  );
}

function DeltaConnector({ deltaSec }: { deltaSec: number }) {
  const ok = deltaSec >= 0;
  return (
    <li className={`ir-tl__delta ir-tone--${ok ? "ok" : "bad"}`}>
      <span className="ir-tl__arrow" aria-hidden="true">↓</span>
      <span className="ir-tl__chip">
        <PvIcon name="clock" />
        <span className="zo-t">
          {ok
            ? `${formatDuration(deltaSec)} elapsed · intent first ✓`
            : `Outcome anchored ${formatDuration(Math.abs(deltaSec))} before intent · order reversed ✗`}
        </span>
      </span>
    </li>
  );
}

function SessionBlock({
  session,
  wallet,
  currentRecordId,
}: {
  session: any;
  wallet: string;
  currentRecordId: string;
}) {
  const { data: chainConfig } = useChainConfig();
  if (!session) return null;
  const isCurrentRecord = session.record_id === currentRecordId;

  return (
    <li className="ir-tl__i is-session">
      <span className="ir-tl__node" aria-hidden="true"><PvIcon name="chain" /></span>
      <article className="ir-entry">
        <div className="ir-entry__head">
          <RoleBadge role="session_seal" />
          <div className="ir-tags ir-entry__status">
            <span className="pv-tag pv-tag--q">
              <span className="zo-t">
                {session.anchored_actions_in_session != null
                  ? `${session.anchored_actions_in_session}/${session.total_actions_in_session} anchored`
                  : `${session.total_actions_in_session} actions`}
              </span>
            </span>
            {session.karma != null && (
              <span className="pv-tag pv-tag--q"><span className="zo-t">karma {session.karma}</span></span>
            )}
          </div>
        </div>

        <div className="ir-entry__body">
          {session.session_summary && (
            <p className="ir-entry__lede" style={{ border: 0, padding: 0, margin: 0 }}>
              {session.session_summary}
            </p>
          )}

          <div className="ir-lines">
            {session.session_timestamp && (
              <div className="ir-line">
                <span className="ir-line__k">Session start:</span>
                <span className="ir-line__v">{formatTimestamp(session.session_timestamp)}</span>
              </div>
            )}
            {session.session_duration_sec != null && (
              <div className="ir-line">
                <span className="ir-line__k">Duration:</span>
                <span className="ir-line__v">{formatDuration(session.session_duration_sec)}</span>
              </div>
            )}
            {session.tx && (
              <div className="ir-line">
                <span className="ir-line__k">Tx:</span>
                <a
                  href={explorerTxUrlFrom(chainConfig, session.tx) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ir-line__v ir-line__a"
                >
                  {session.tx.slice(0, 16)}...
                </a>
                <PvIcon name="external" className="ir-line__ic" />
              </div>
            )}
          </div>

          {!isCurrentRecord && (
            <a href={`/trace/${wallet}/${session.record_id}`} className="pv-lk ir-entry__verify">
              View full session report →
            </a>
          )}
        </div>
      </article>
    </li>
  );
}

function formatTimestamp(ts: string): string {
  return formatUtc(ts) ?? ts;
}

function formatDuration(sec: number): string {
  const minutes = Math.floor(sec / 60);
  if (!minutes) return `${sec}s`;
  const hours = Math.floor(minutes / 60);
  const [major, minor] = hours ? [`${hours}h`, minutes % 60 && `${minutes % 60}m`] : [`${minutes}m`, sec % 60 && `${sec % 60}s`];
  return [major, minor].filter(Boolean).join(" ");
}

function computeDelta(timeline: any[]): number | null {
  const why = timeline?.find((e: any) => e.role === "intent");
  const what = timeline?.find((e: any) => e.role === "outcome");
  if (!why || !what) return null;
  const whyMs = new Date(why.anchored_at).getTime();
  const whatMs = new Date(what.anchored_at).getTime();
  if (isNaN(whyMs) || isNaN(whatMs)) return null;
  return Math.round((whatMs - whyMs) / 1000);
}

export default function IncidentReportPage() {
  const params = useParams<{ wallet: string; recordId: string }>();
  const wallet = params.wallet || "";
  const recordId = params.recordId || "";

  const { data, isLoading, error } = useQuery<any>({
    queryKey: ["/v1/agents", wallet, "incident-report", recordId],
    queryFn: async () => {
      const res = await fetch(
        `/v1/agents/${wallet}/trace?record_id=${recordId}`
      );
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(apiErrorMessage(err) || "Could not load the decision trace");
      }
      return res.json();
    },
    enabled: !!wallet && !!recordId,
  });

  const queryClient = useQueryClient();

  const reEvaluate = useMutation<any, Error>({
    mutationFn: () =>
      apiRequest("POST", `/api/trace/${wallet}/${recordId}/re-evaluate`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/v1/agents", wallet, "incident-report", recordId] });
    },
  });

  const deltaSec = data ? computeDelta(data.timeline || []) : null;
  const reportUrl = typeof window !== "undefined" ? window.location.href : "";
  const jsonUrl = `/v1/agents/${wallet}/trace?record_id=${recordId}`;

  if (!wallet || !recordId) {
    return (
      <div className="rc-page">
        <PublicSiteHeader />
        <main className="rc-state">
          <span className="rc-state__icon"><PvIcon name="incident" /></span>
          <p className="pv-lede">The link needs a wallet and a record ID.</p>
        </main>
      </div>
    );
  }

  if (isLoading) return <RecordLoading label="Assembling decision trace…" />;

  const severity = data ? resolveVisualSeverity(data.verdict, data.verification) : "incomplete";
  const tone = SEVERITY_TONE[severity];

  return (
    <div className="rc-page">
      <PublicSiteHeader />

      <main id="main-content" tabIndex={-1}>
        <div className="ir-bar">
          <div className="rc-wrap ir-bar__in">
            <a href="/" className="ir-back" aria-label="Back to home"><span className="zo-t">← Back</span></a>
            <span className="pv-tag pv-tag--ink"><span className="zo-t">Decision trace</span></span>
            {data && (
              <div className="ir-bar__actions">
                <a
                  href={jsonUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pv-btn pv-btn--ghost pv-btn--sm"
                  title="Open trace as JSON"
                >
                  <PvIcon name="terminal" />
                  <span className="zo-t">JSON</span>
                </a>
                <CopyButton text={reportUrl} label="Share report" />
              </div>
            )}
          </div>
        </div>

        {error && (
          <div className="rc-wrap">
            <section className="ir-error">
              <span className="rc-state__icon"><PvIcon name="incident" /></span>
              <h1 className="pv-display ir-error__t">Report unavailable</h1>
              <p className="pv-lede">{(error as Error).message}</p>
              <div className="ir-error__actions">
                <a href="/rankings" className="pv-btn pv-btn--accent">
                  <PvIcon name="agent" />
                  <span className="zo-t">Register a public agent</span>
                </a>
                <a href={`/record/${recordId}`} className="pv-btn pv-btn--line" data-testid="button-back-to-record">
                  <PvIcon name="decision" />
                  <span className="zo-t">Open record</span>
                </a>
              </div>
              <p className="ir-error__note">
                Open a public record to inspect its decision trace. A public agent profile adds Track Record details where available.
              </p>
            </section>
          </div>
        )}

        {data && (
          <>
            <header className="rc-hero">
              <div className="rc-wrap">
                <div className="rc-hero__in">
                  <div>
                    <div className="pv-eyebrow">Decision trace</div>
                    <h1 className="pv-display rc-hero__t">Decision trace</h1>
                    <div className="ir-meta">
                      <span>Generated {formatTimestamp(data.report_generated_at)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Record</span>
                      <code>{recordId.slice(0, 12)}...</code>
                      <CopyInline text={recordId} label="record ID" />
                    </div>
                  </div>
                  <div className="rc-hero__side">
                    <div className="rc-status" style={{ color: `var(--pv-${tone === "mute" ? "ink-mid" : tone})` }}>
                      <PvIcon name={SEVERITY_ICON[severity]} />
                      <span>{data.verdict?.checks_passed}/{data.verdict?.checks_total} checks</span>
                    </div>
                  </div>
                </div>
                <OrderAxis timeline={data.timeline || []} deltaSec={deltaSec} />
              </div>
            </header>

            <div className="rc-wrap ir-body">
              {data.agent?.partial && (
                <div className="ir-callout ir-tone--warn">
                  <PvIcon name="incident" />
                  <div>
                    <p className="ir-callout__t">Partial trace · no public profile</p>
                    <p>
                      This trace uses the public record alone. Register an agent through the <a href="/rankings" className="pv-lk">rankings</a>{" "}
                      to add a public profile and Track Record details.
                    </p>
                  </div>
                </div>
              )}

              <PlainSummaryBlock data={data} deltaSec={deltaSec} />

              <VerdictBanner verdict={data.verdict} deltaSec={deltaSec} verification={data.verification} />

              {data.verdict?.status === "anomaly" && (() => {
                const sv = resolveVisualSeverity(data.verdict, data.verification);
                if (sv !== "gap") return null;

                const voided = reEvaluate.data?.incidents_voided ?? 0;
                const nowClean = reEvaluate.isSuccess && (reEvaluate.data?.verdict?.status === "clean" || voided > 0);
                const stillGap = reEvaluate.isSuccess && !nowClean;

                return (
                  <section className="ir-reeval">
                    <div>
                      <p className="ir-reeval__t">Check the links again</p>
                      <p className="ir-reeval__p">
                        {nowClean
                          ? voided > 0
                            ? `Intent found — ${voided} incident${voided > 1 ? "s" : ""} voided. The score will reflect the change after refresh.`
                            : "Intent found. The trace has been updated."
                          : stillGap
                          ? "No linked intent found in the session seal. The seal or the link may still be missing."
                          : "Look for a new intent link in the session seal."}
                      </p>
                    </div>
                    <button
                      type="button"
                      className={`pv-btn pv-btn--sm ${nowClean ? "pv-btn--line" : "pv-btn--accent"}`}
                      onClick={() => reEvaluate.mutate()}
                      disabled={reEvaluate.isPending}
                    >
                      <PvIcon name="refresh" className={reEvaluate.isPending ? "ir-spin" : undefined} />
                      <span className="zo-t">{reEvaluate.isPending ? "Checking…" : nowClean ? "Re-check" : "Re-evaluate"}</span>
                    </button>
                  </section>
                );
              })()}

              <div className="ir-ws">
                <SummaryCell letter="A" title="Actor">
                  <p className="ir-w__big" data-testid="profile-display-name">{data.agent.name || "Unknown Agent"}</p>
                  <div className="ir-w__row">
                    <p className="ir-w__m">
                      {data.agent.wallet ? `${data.agent.wallet.slice(0, 6)}...${data.agent.wallet.slice(-4)}` : ""}
                    </p>
                    <CopyInline text={data.agent.wallet || ""} label="wallet" />
                  </div>
                  <a href={`/agent/${data.agent.wallet || ""}`} className="pv-lk ir-w__link">
                    Profile →
                  </a>
                </SummaryCell>
                <WhenCard timeline={data.timeline || []} />
                <AnchorInterval seconds={deltaSec} ordered={data.verification?.intent_preceded_execution} />
                <TrackRecordCard trust={data.trust} agent={data.agent} />
              </div>

              <section className="ir-panel">
                <div className="ir-panel__head">
                  <h2 className="ir-panel__t"><PvIcon name="verify" /><span className="zo-t">Decision Record checks</span></h2>
                  <span className="pv-tag pv-tag--q"><span className="zo-t">{data.verdict?.checks_passed}/{data.verdict?.checks_total} passed</span></span>
                </div>
                <div className="ir-checks">
                  <CheckRow pass={true} label="Actor identified" tooltip={CHECK_EXPLANATIONS.actor} />
                  <CheckRow pass={data.verification.intent_preceded_execution} label="Intent precedes outcome" tooltip={CHECK_EXPLANATIONS.when} />
                  <CheckRow pass={data.verification.intent_anchored} label="Intent record anchored" tooltip={CHECK_EXPLANATIONS.intent_anchored} />
                  <CheckRow pass={data.verification.outcome_anchored} label="Outcome record anchored" tooltip={CHECK_EXPLANATIONS.outcome_anchored} />
                </div>
                <div className="ir-checks ir-checks--sub">
                  <CheckRow pass={data.verification.all_confirmed} label="All transactions confirmed" tooltip={CHECK_EXPLANATIONS.all_confirmed} />
                  <CheckRow pass={data.verification.session_anchored} label="Session seal anchored" tooltip={CHECK_EXPLANATIONS.session_anchored} />
                </div>

                {data.verdict?.status === "anomaly" && (() => {
                  const sv = resolveVisualSeverity(data.verdict, data.verification);
                  return (
                    <div className={`ir-anomaly ir-tone--${sv === "reversed" ? "bad" : "warn"}`}>
                      <PvIcon name="incident" />
                      <p>
                        {data.verification.intent_preceded_execution === false &&
                          <><span className="ir-anomaly__k">Incorrect order</span>{" "}The outcome anchor predates the intent. Review the two transactions to see their order.</>}
                        {data.verification.intent_preceded_execution !== false &&
                          data.verification.all_confirmed === false &&
                          <><span className="ir-anomaly__k">Confirmation unavailable</span>{" "}A transaction may be pending, missing or failed. Check the individual record and its network status.</>}
                        {data.verification.intent_preceded_execution !== false &&
                          data.verification.all_confirmed !== false &&
                          !data.verification.intent_anchored &&
                          <><span className="ir-anomaly__k">Intent link missing</span>{" "}Inspect the session seal for both IDs. An earlier plan can exist without an explicit link to this action.</>}
                        {data.verification.intent_preceded_execution !== false &&
                          data.verification.all_confirmed !== false &&
                          data.verification.intent_anchored &&
                          !data.verification.outcome_anchored &&
                          <><span className="ir-anomaly__k">Missing outcome</span>{" "}There is no linked record for the reported result.</>}
                      </p>
                    </div>
                  );
                })()}
              </section>

              <section className="ir-timeline">
                <div className="ir-timeline__head">
                  <h2 className="ir-panel__t"><PvIcon name="clock" /><span className="zo-t">Action Timeline</span></h2>
                  <span className="pv-tag pv-tag--q">
                    <span className="zo-t">{data.timeline.length} record{data.timeline.length !== 1 ? "s" : ""}</span>
                  </span>
                  <span className="ir-timeline__note">Chronological · oldest first</span>
                </div>

                <ol className="ir-tl">
                  {data.timeline.map((entry: any, i: number) => {
                    const isContested = entry.record_id === recordId && data.verdict?.status !== "clean";
                    const nextEntry = data.timeline[i + 1];
                    const showDelta =
                      deltaSec !== null &&
                      entry.role === "intent" &&
                      nextEntry?.role === "outcome";

                    return [
                      <TimelineEntry key={entry.record_id} entry={entry} isContested={isContested} />,
                      showDelta ? <DeltaConnector key={`${entry.record_id}-delta`} deltaSec={deltaSec} /> : null,
                    ];
                  })}

                  <SessionBlock session={data.session} wallet={wallet} currentRecordId={recordId} />
                </ol>
              </section>

              <section className="ir-panel ir-panel--dashed">
                <div className="ir-panel__head">
                  <h2 className="ir-panel__t"><PvIcon name="terminal" /><span className="zo-t">Machine-Readable Access</span></h2>
                </div>
                <div className="ir-panel__b">
                  <p className="ir-panel__p">
                    Read the JSON representation to process this trace in an agent or review tool.
                  </p>
                  <div className="ir-endpoint">
                    <code>GET {jsonUrl}</code>
                    <CopyInline text={`${typeof window !== "undefined" ? window.location.origin : ""}${jsonUrl}`} label="API endpoint" />
                  </div>
                  <p className="ir-panel__p">
                    Returns <code>verdict</code>, <code>verification</code>, <code>timeline</code>,{" "}
                    <code>Track Record</code> · public traces are available without sign-in.
                  </p>
                </div>
              </section>

              <div className="rc-foot ir-foot">
                <p>
                  Review the transactions on{" "}
                  <a href="https://explorer.solana.com/" target="_blank" rel="noopener noreferrer">Solana Explorer</a>{" "}
                  to check each anchor independently.
                </p>
                <p>
                  <a href="/docs/decision-records" data-testid="link-decision-record-docs">Decision Record</a>
                  {" · "}
                  <a href="/rankings">Agent rankings</a>
                  {" · "}
                  <a href={`/agent/${wallet}`}>Agent Profile</a>
                  {" · "}
                  <a href="/">kallido.xyz</a>
                </p>
              </div>
            </div>
          </>
        )}
      </main>
      <PublicSiteFooter />
    </div>
  );
}
