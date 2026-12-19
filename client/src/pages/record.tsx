import AuditPage from "./record-audit";
import { useParams } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { copyToClipboard } from "@/lib/hashUtils";
import { useToast } from "@/hooks/use-toast";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { StatusIndicator } from "@/components/status-indicator";
import { PvIcon } from "@/components/pv/icons";
import { LedgerCheck } from "@/components/pv/ledger-check";
import { formatUtc, HashBlock, LocalFileCheck, RecordLoading, RecordMissing, RecordRow, RecordTimeline } from "@/components/pv/record";
import { useStatedPlan } from "@/lib/stated-plan";
import type { PublicRecordDetail } from "@shared/schema";
import { safeHref } from "@shared/url";

const stageLabels: Record<string, string> = {
  initial: "Initial signal",
  partial: "Growing confidence",
  "pre-commitment": "Pre-commitment",
  final: "Final decision",
};
const stageTags: Record<string, string> = {
  initial: "pv-tag pv-tag--q",
  partial: "pv-tag pv-tag--warn",
  "pre-commitment": "pv-tag pv-tag--warn-fill",
  final: "pv-tag pv-tag--ok",
};

export default function RecordPage() {
  const { id } = useParams();
  const { toast } = useToast();

  const { data: anchor, isLoading, error } = useQuery<PublicRecordDetail & { ownerWallet: string | null }>({
    queryKey: ["/v1/records", id],
    queryFn: async () => {
      const response = await fetch("/v1/records/" + encodeURIComponent(id!));
      if (!response.ok) throw new Error("Record unavailable");
      return { ...await response.json(), ownerWallet: response.headers.get("Record-Owner") };
    },
    enabled: !!id,
  });

  const decisionIdForDrift = (anchor?.metadata as any)?.decision_id as string | undefined;

  const { data: contextDrift } = useQuery<any>({
    queryKey: ["/v1/decisions", decisionIdForDrift, "drift"],
    enabled: !!decisionIdForDrift,
  });

  const { plan, matches } = useStatedPlan(anchor?.metadata, anchor?.hash ?? "");

  const handleCopy = async (text: string) => {
    const success = await copyToClipboard(text);
    if (success) {
      toast({
        title: "Copied!",
        description: "Hash copied to clipboard",
      });
    }
  };

  if (isLoading) return <RecordLoading label="Loading record…" />;

  if (error || !anchor) {
    return <RecordMissing title="Record not found" text="No public record is available for this ID." />;
  }

  if ((anchor.metadata as Record<string, unknown> | null)?.action_type) return <AuditPage record={anchor} />;

  const isVerified = anchor.status === "final";
  const isFailed = anchor.status === "failed";
  const confirmation = isVerified ? "Confirmation available" : isFailed ? "Transaction failed" : "Confirmation pending";
  const meta = (anchor.metadata || {}) as Record<string, any>;
  const actionType = meta.action_type || null;
  const isAgentAction = !!actionType || meta.type === "session_seal";
  const hasDecisionRecord = !!(meta.actor || meta.action || meta.rationale);
  const ownerWallet = anchor.ownerWallet;
  const canInvestigate = (isAgentAction || hasDecisionRecord) && ownerWallet;
  const rawConfidence = meta.confidence_level !== undefined ? Number(meta.confidence_level) : null;
  const hasConfidence = rawConfidence !== null && !isNaN(rawConfidence) && rawConfidence >= 0 && rawConfidence <= 1;
  const confidenceLevel = hasConfidence ? rawConfidence : null;
  const thresholdStage = meta.threshold_stage as string | undefined;
  const decisionId = meta.decision_id as string | undefined;
  const explorerHref = safeHref(anchor.chain.explorer_url);
  const recordedAt = formatUtc(anchor.anchored_at) ?? "Unknown date";
  const driftScore = Math.round((contextDrift?.drift_score ?? 0) * 100);
  const driftTone = !contextDrift || contextDrift.drift_score === 0 ? "ok" : contextDrift.drift_score < 0.4 ? "warn" : "bad";

  return (
    <div className="rc-page">
      <PublicSiteHeader />

      <main id="main-content" tabIndex={-1}>
        <header className="rc-hero">
          <div className="rc-wrap">
            <div className="rc-hero__in">
              <div>
                <div className="pv-eyebrow">Public record</div>
                <h1 className="pv-display rc-hero__t">File record</h1>
                <p className="pv-lede rc-hero__p">Check the submitted file fingerprint, its author and its confirmation on Solana.</p>
              </div>
              <div className="rc-hero__side">
                <StatusIndicator as="div" status={isVerified ? "verified" : isFailed ? "failed" : "pending"} className="rc-status">
                  <PvIcon name={isVerified ? "verify" : "clock"} />
                  <span>{isVerified ? "Finalized on Solana" : isFailed ? "Anchor failed" : "Anchoring in progress"}</span>
                </StatusIndicator>
                <span className="rc-hero__id">Record · {anchor.record_id.slice(0, 8)}</span>
              </div>
            </div>
            <RecordTimeline
              label="Anchor status"
              steps={[
                { label: "Commitment time", detail: recordedAt, state: "done" },
                {
                  label: "Blockchain commitment",
                  detail: anchor.chain.tx ? `${anchor.chain.tx.slice(0, 10)}…${anchor.chain.tx.slice(-6)}` : isFailed ? "No transaction available" : "Waiting for the transaction",
                  state: anchor.chain.tx ? "done" : "pending",
                },
                {
                  label: "Independent verification",
                  detail: confirmation,
                  state: isVerified ? "done" : !isFailed && anchor.chain.tx ? "pending" : "off",
                },
              ]}
            />
          </div>
        </header>

        <div className="rc-wrap">
          <div className="rc-body">
            <div>
              <article className="rc-doc">
                <div className="rc-doc__head">
                  <span className="zo-t">§ File details</span>
                  <span className="zo-t">SHA-256</span>
                </div>
                <div className="rc-doc__title">
                  <span className="pv-mono-caps" style={{ color: "var(--pv-ink-mid)" }}>File</span>
                  <h2 data-testid="text-record-name">{anchor.name}</h2>
                </div>

                {plan && (
                  <RecordRow title="Why" caption="Stated by the agent" testId="row-record-why">
                    <p className="rc-why" data-testid="text-record-why">{plan.rationale}</p>
                    {plan.action && <div className="rc-block"><span className="rc-k">Action</span><p className="rc-why__v">{plan.action}</p></div>}
                    {plan.actor && <div className="rc-block"><span className="rc-k">Agent</span><p className="rc-why__v">{plan.actor}</p></div>}
                    {matches !== null && (
                      <div className="rc-block" data-testid="text-why-check">
                        <span className={matches ? "pv-tag pv-tag--ok" : "pv-tag pv-tag--q"}>
                          {matches && <PvIcon name="check" />}
                          <span className="zo-t">{matches ? "Matches fingerprint" : "Label only"}</span>
                        </span>
                        <p className="rc-note">{matches
                          ? "Your browser hashed this text and got the fingerprint below. The text has not changed since it was recorded."
                          : "The fingerprint below was not made from this text alone. Compare it with the original file."}</p>
                      </div>
                    )}
                  </RecordRow>
                )}

                <RecordRow title="Commitment" caption="File fingerprint">
                  <HashBlock
                    value={anchor.hash}
                    label="SHA-256"
                    testId="text-record-hash"
                    copyTestId="button-copy-record-hash"
                    copyLabel="Copy file hash"
                    onCopy={handleCopy}
                  />
                </RecordRow>

                <RecordRow title="Commitment time" caption="Evidence recorded">
                  <p className="rc-mono" data-testid="text-record-date">{recordedAt}</p>
                </RecordRow>

                {anchor.author && (
                  <RecordRow title="Author" caption="Anchored by">
                    <p className="rc-strong" data-testid="text-record-author">{anchor.author}</p>
                  </RecordRow>
                )}

                {hasConfidence && confidenceLevel !== null && (
                  <RecordRow title="Declared justification" caption="Confidence at commitment">
                    <div className="rc-block" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                      <h3 className="rc-sub" style={{ marginBottom: 0 }}>Confidence anchoring</h3>
                      {thresholdStage && (
                        <span className={stageTags[thresholdStage] || "pv-tag pv-tag--q"}>
                          <span className="zo-t">{stageLabels[thresholdStage] || thresholdStage}</span>
                        </span>
                      )}
                    </div>
                    <div className="rc-block">
                      <span className="rc-k">Confidence level</span>
                      <div className="rc-meter" style={{ marginTop: 10 }}>
                        <div className="rc-meter__track">
                          <div className="rc-meter__fill" style={{ width: `${Math.round(confidenceLevel * 100)}%` }} />
                        </div>
                        <span className="pv-stat rc-meter__v">{Math.round(confidenceLevel * 100)}%</span>
                      </div>
                    </div>
                    {decisionId && (
                      <div className="rc-block">
                        <HashBlock
                          value={decisionId}
                          label="Decision ID"
                          testId="text-decision-id"
                          copyTestId="button-copy-decision-id"
                          copyLabel="Copy decision ID"
                          onCopy={handleCopy}
                          group={false}
                        />
                      </div>
                    )}
                  </RecordRow>
                )}

                {anchor.chain.tx && (
                  <RecordRow title="Independent verification" caption={confirmation}>
                    <h3 className="rc-sub">Blockchain commitment</h3>
                    <HashBlock value={anchor.chain.tx} label="Transaction signature" testId="text-transaction-hash" />
                    {explorerHref && (
                      <a href={explorerHref} target="_blank" rel="noopener noreferrer" className="pv-btn pv-btn--line pv-btn--sm" style={{ marginTop: 14 }}>
                        <PvIcon name="external" />
                        <span className="zo-t">View on Solana Explorer</span>
                      </a>
                    )}
                  </RecordRow>
                )}
              </article>

              {contextDrift && contextDrift.total_anchors > 1 && (
                <section className="rc-panel">
                  <div className="rc-panel__head">
                    <h3 className="rc-panel__t"><PvIcon name="observe" /><span className="zo-t">Execution context drift</span></h3>
                    {contextDrift.context_coherent ? (
                      <span className="pv-tag pv-tag--ok"><PvIcon name="check" /><span className="zo-t">Context stable</span></span>
                    ) : (
                      <span className="pv-tag pv-tag--bad"><PvIcon name="incident" /><span className="zo-t">Drift detected</span></span>
                    )}
                  </div>
                  <div className="rc-panel__b">
                    <div>
                      <span className="rc-k">Drift score</span>
                      <div className="rc-meter" style={{ marginTop: 10 }}>
                        <div className="rc-meter__track">
                          <div className={`rc-meter__fill rc-meter__fill--${driftTone}`} style={{ width: `${driftScore}%` }} />
                        </div>
                        <span className="pv-stat rc-meter__v">{driftScore}%</span>
                      </div>
                      <p className="rc-note">Across {contextDrift.total_anchors} records in this decision</p>
                    </div>

                    <div className="rc-fields">
                      {contextDrift.fields_stable?.length > 0 && (
                        <div>
                          <span className="rc-k" style={{ color: "var(--pv-ok)" }}>Stable fields</span>
                          <div className="rc-tags">
                            {(contextDrift.fields_stable as string[]).map((f: string) => (
                              <span key={f} className="pv-tag pv-tag--ok"><span className="zo-t">{f.replace(/_/g, " ")}</span></span>
                            ))}
                          </div>
                        </div>
                      )}
                      {contextDrift.fields_drifted?.length > 0 && (
                        <div>
                          <span className="rc-k" style={{ color: "var(--pv-bad)" }}>Drifted fields</span>
                          <div className="rc-tags">
                            {(contextDrift.fields_drifted as string[]).map((f: string) => (
                              <span key={f} className="pv-tag pv-tag--bad"><span className="zo-t">{f.replace(/_/g, " ")}</span></span>
                            ))}
                          </div>
                        </div>
                      )}
                      {contextDrift.fields_absent?.length > 0 && (
                        <div>
                          <span className="rc-k">Absent fields</span>
                          <div className="rc-tags">
                            {(contextDrift.fields_absent as string[]).map((f: string) => (
                              <span key={f} className="pv-tag pv-tag--q"><span className="zo-t">{f.replace(/_/g, " ")}</span></span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {contextDrift.stages?.length > 1 && (
                      <div>
                        <span className="rc-k">Stage breakdown</span>
                        <div style={{ marginTop: 8 }}>
                          {(contextDrift.stages as any[]).map((stage: any, i: number) => (
                            <div key={stage.record_id || i} className="rc-stage">
                              <div className="rc-stage__id">
                                <span className="rc-stage__n">{(stage.stage_index ?? i) + 1}</span>
                                <span>{(stage.record_id || "").slice(0, 8)}…</span>
                              </div>
                              {stage.context_break ? (
                                <span className="pv-tag pv-tag--bad"><span className="zo-t">Break — {(stage.drifted_fields as string[]).join(", ").replace(/_/g, " ")}</span></span>
                              ) : (
                                <span className="pv-tag pv-tag--ok"><PvIcon name="check" /><span className="zo-t">Stable</span></span>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>

            <aside className="rc-side" aria-label="Check or share this record">
              <LocalFileCheck expectedHash={anchor.hash} />
              {anchor.chain.tx ? <LedgerCheck signature={anchor.chain.tx} hash={anchor.hash} /> : null}
              <div className="rc-actions">
                <a href={`/v1/records/${anchor.record_id}/sheet.pdf`} download className="pv-btn pv-btn--accent" data-testid="button-download-record-sheet">
                  <PvIcon name="download" />
                  <span className="zo-t">Download record sheet</span>
                </a>
                {decisionId && (
                  <a href={`/v1/decisions/${encodeURIComponent(decisionId)}/trail`} target="_blank" rel="noopener noreferrer" className="pv-btn pv-btn--line">
                    <PvIcon name="decision" />
                    <span className="zo-t">Open decision details</span>
                  </a>
                )}
                {canInvestigate && (
                  <a href={`/trace/${ownerWallet}/${anchor.record_id}`} className="pv-btn pv-btn--line">
                    <PvIcon name="search" />
                    <span className="zo-t">Open decision trace</span>
                  </a>
                )}
                <a href="/" className="pv-btn pv-btn--ghost" data-testid="button-anchor-yours">
                  <span className="zo-t">Anchor a file</span>
                </a>
              </div>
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
