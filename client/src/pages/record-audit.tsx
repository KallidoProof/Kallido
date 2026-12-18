import { useEffect } from "react";
import { useParams, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { copyToClipboard } from "@/lib/hashUtils";
import { PvIcon, type PvIconName } from "@/components/pv/icons";
import { formatUtc, HashBlock, RecordLoading, RecordMissing, RecordRow, RecordTimeline } from "@/components/pv/record";
import type { PublicRecordDetail } from "@shared/schema";
import { safeHref } from "@shared/url";

const ACTION_TYPE_CONFIG: Record<string, { label: string; icon: PvIconName }> = {
  trade_execution: { label: "Trade Execution", icon: "coins" },
  code_deploy: { label: "Code Deploy", icon: "terminal" },
  data_access: { label: "Data Access", icon: "lock" },
  content_generation: { label: "Content Generation", icon: "decision" },
  api_call: { label: "API Call", icon: "webhook" },
  other: { label: "Other", icon: "act" },
};

const DECISION_CONFIG: Record<string, { label: string; icon: PvIconName; tone: "ok" | "bad" | "warn" }> = {
  approved: { label: "Approved", icon: "check", tone: "ok" },
  rejected: { label: "Rejected", icon: "close", tone: "bad" },
  deferred: { label: "Deferred", icon: "clock", tone: "warn" },
};

const RISK_CONFIG: Record<string, { label: string; tag: string }> = {
  low: { label: "Low", tag: "pv-tag pv-tag--ok" },
  medium: { label: "Medium", tag: "pv-tag pv-tag--warn" },
  high: { label: "High", tag: "pv-tag pv-tag--warn-fill" },
  critical: { label: "Critical", tag: "pv-tag pv-tag--bad" },
};

export default function AuditPage({ record: anchor }: { record: PublicRecordDetail }) {
  const { toast } = useToast();
  const meta = anchor.metadata as Record<string, any>;

  const handleCopy = async (text: string, label = "Copied to clipboard") => {
    const success = await copyToClipboard(text);
    if (success) toast({ title: label });
  };

  const isVerified = anchor.status === "final";
  const isFailed = anchor.status === "failed";
  const actionConfig = ACTION_TYPE_CONFIG[meta.action_type] ?? { label: String(meta.action_type).replace(/_/g, " "), icon: "act" as const };
  const decisionConfig = DECISION_CONFIG[meta.decision];
  const riskConfig = RISK_CONFIG[meta.risk_level];
  const actionAt = formatUtc(meta.timestamp) ?? "—";
  const anchoredAt = formatUtc(anchor.anchored_at) ?? "—";
  const explorerHref = safeHref(anchor.chain.explorer_url);

  return (
    <div className="rc-page">
      <PublicSiteHeader />

      <main id="main-content" tabIndex={-1}>
        <header className="rc-hero">
          <div className="rc-wrap">
            <div className="rc-hero__in">
              <div>
                <div className="pv-eyebrow">Agent decision record</div>
                <h1 className="pv-display rc-hero__t">
                  {isVerified ? <>Final <em>agent action</em></> : isFailed ? "Anchor failed" : "Awaiting confirmation"}
                </h1>
                <p className="pv-lede rc-hero__p">
                  Review the submitted action and its Solana transaction.
                </p>
                <div className="rc-hero__tags">
                  <span className="pv-tag pv-tag--ink">
                    <PvIcon name={actionConfig.icon} />
                    <span className="zo-t">{actionConfig.label}</span>
                  </span>
                  {decisionConfig && <span className={`pv-tag pv-tag--${decisionConfig.tone}`}>
                    <PvIcon name={decisionConfig.icon} />
                    <span className="zo-t">{decisionConfig.label}</span>
                  </span>}
                  {riskConfig && <span className={riskConfig.tag}>
                    <span className="zo-t">Risk: {riskConfig.label}</span>
                  </span>}
                </div>
              </div>
              <div className="rc-hero__side">
                {decisionConfig && <div className="rc-status" style={{ color: `var(--pv-${decisionConfig.tone})` }}>
                  <PvIcon name={decisionConfig.icon} />
                  <span>Decision · {decisionConfig.label}</span>
                </div>}
                <span className="rc-hero__id">Record · {anchor.record_id.slice(0, 8)}</span>
              </div>
            </div>
            <RecordTimeline
              label="Record status"
              steps={[
                { label: "Action timestamp", detail: actionAt, state: meta.timestamp ? "done" : "off" },
                { label: "Anchored at", detail: anchoredAt, state: "done" },
                {
                  label: "Verified on Solana",
                  detail: isVerified ? "Confirmation available" : isFailed ? "Transaction failed" : "Confirmation pending",
                  state: isVerified ? "done" : isFailed ? "off" : "pending",
                },
              ]}
            />
          </div>
        </header>

        <div className="rc-wrap">
          <div className="rc-body">
            <article className="rc-doc">
              <div className="rc-doc__head">
                <span className="zo-t">§ Action details</span>
                {isVerified && (
                  <span className="pv-tag pv-tag--ok">
                    <PvIcon name="check" />
                    <span className="zo-t">Verified on Solana</span>
                  </span>
                )}
              </div>

              <div className="rc-doc__title">
                <span className="pv-mono-caps" style={{ color: "var(--pv-ink-mid)" }}>Action</span>
                <h2>{meta.action_description || anchor.name}</h2>
              </div>

              {meta.risk_summary && (
                <RecordRow title="Risk analysis" caption={riskConfig ? `Risk: ${riskConfig.label}` : "As declared by the agent"}>
                  <p className="rc-text">{meta.risk_summary}</p>
                </RecordRow>
              )}

              <RecordRow title="Actor" caption="Agent and session">
                <div className="rc-grid2">
                  <div>
                    <span className="rc-k">Agent ID</span>
                    <p className="rc-mono">{meta.agent_id || "—"}</p>
                  </div>
                  <div>
                    <span className="rc-k">Session ID</span>
                    <p className="rc-mono">{meta.session_id || "—"}</p>
                  </div>
                  <div>
                    <span className="rc-k">Action Timestamp</span>
                    <p className="rc-mono">{actionAt}</p>
                  </div>
                  <div>
                    <span className="rc-k">Anchored at</span>
                    <p className="rc-mono" data-testid="text-record-date">{anchoredAt}</p>
                  </div>
                </div>
              </RecordRow>

              <RecordRow title="Inputs" caption="SHA-256 of analyzed data">
                {meta.inputs_hash ? (
                <HashBlock
                  value={meta.inputs_hash}
                  label="Inputs Hash"
                  copyTestId="button-copy-inputs-hash"
                  copyLabel="Copy inputs hash"
                  onCopy={(v) => handleCopy(v, "Inputs hash copied")}
                />
                ) : (
                  <p className="rc-mono rc-text--soft">—</p>
                )}
                {meta.inputs_manifest && meta.inputs_manifest.fields && (
                  <div className="rc-block" style={{ marginTop: 16 }}>
                    <h3 className="rc-sub">Inputs Manifest <span className="rc-text--soft" style={{ fontSize: ".85rem" }}>(what the hash covers)</span></h3>
                    <span className="rc-k">Analyzed fields</span>
                    <div className="rc-tags" style={{ marginTop: 8 }}>
                      {meta.inputs_manifest.fields.map((field: string, i: number) => (
                        <span key={i} className="pv-tag pv-tag--ink"><span className="zo-t">{field}</span></span>
                      ))}
                    </div>
                    {meta.inputs_manifest.sources && meta.inputs_manifest.sources.length > 0 && (
                      <>
                        <span className="rc-k" style={{ display: "block", marginTop: 14 }}>Data sources</span>
                        <div className="rc-tags" style={{ marginTop: 8 }}>
                          {meta.inputs_manifest.sources.map((src: string, i: number) => (
                            <span key={i} className="pv-tag pv-tag--q"><span className="zo-t">{src}</span></span>
                          ))}
                        </div>
                      </>
                    )}
                    {meta.inputs_manifest.hash_method && (
                      <>
                        <span className="rc-k" style={{ display: "block", marginTop: 14 }}>Hash method</span>
                        <p className="rc-note">{meta.inputs_manifest.hash_method}</p>
                      </>
                    )}
                  </div>
                )}
              </RecordRow>

              {meta.context && Object.keys(meta.context).length > 0 && (
                <RecordRow title="Context" caption="As declared by the agent">
                  <pre className="rc-pre">{JSON.stringify(meta.context, null, 2)}</pre>
                </RecordRow>
              )}
            </article>

            <aside className="rc-side" aria-label="Ledger entry">
              <section className="rc-check">
                <div className="rc-check__head">
                  <PvIcon name="block" />
                  <h2 className="zo-t">Solana record</h2>
                </div>
                <HashBlock
                  value={anchor.record_id}
                  label="Record ID"
                  testId="text-record-id"
                  copyTestId="button-copy-record-id"
                  copyLabel="Copy record ID"
                  onCopy={(v) => handleCopy(v, "Record ID copied")}
                  group={false}
                />
                {anchor.chain.tx && (
                  <HashBlock value={anchor.chain.tx} label="Transaction signature (Solana)" testId="text-transaction-hash" />
                )}
                {explorerHref && (
                  <a href={explorerHref} target="_blank" rel="noopener noreferrer" className="pv-btn pv-btn--line pv-btn--block">
                    <PvIcon name="external" />
                    <span className="zo-t">View on Solana Explorer</span>
                  </a>
                )}
              </section>
              <div className="rc-actions">
                <a href={`/record/${anchor.record_id}.json`} className="pv-btn pv-btn--ghost" data-testid="link-raw-record">
                  <span className="zo-t">Open raw record</span>
                </a>
              </div>
              <p className="rc-note">
                Schema{" "}
                <a href="/.well-known/kallido-record-schema.json" target="_blank" rel="noopener noreferrer" className="pv-lk">
                  Kallido Decision Record
                </a>
              </p>
            </aside>
          </div>

          <div className="rc-foot">
            <p>Powered by <a href="https://solana.com/" target="_blank" rel="noopener noreferrer">Solana</a> · ledger network</p>
            <p>Record ID · {anchor.record_id}</p>
          </div>
        </div>
      </main>
      <PublicSiteFooter />
    </div>
  );
}
