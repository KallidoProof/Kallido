import { useCopy } from "@/hooks/use-copy";
import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { StatusIndicator } from "@/components/status-indicator";
import { useToast } from "@/hooks/use-toast";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { format, formatDistanceToNow } from "date-fns";
import { useState } from "react";
import { PvIcon } from "@/components/pv/icons";
import { AgentMark } from "@/components/pv/agent-mark";
import { RecordLoading, RecordMissing, RecordRow, RecordTimeline, type TimelineStep } from "@/components/pv/record";

interface EndorsementDetail {
  id: string;
  subject_wallet: string;
  endorser_wallet: string;
  endorser_name: string;
  domain: string;
  framework: string;
  title: string;
  description: string | null;
  expires_at: string | null;
  status: string;
  created_at: string;
  revoked_at: string | null;
}

const DOMAIN_LABELS: Record<string, string> = {
  healthcare: "Healthcare",
  finance: "Finance",
  legal: "Legal",
  security: "Security",
  research: "Research",
  other: "Other",
};

function CopyButton({ value, label }: { value: string; label: string }) {
  const { toast } = useToast();
  const { copied, copy: write } = useCopy();
  async function copy() {
    if (await write(value)) toast({ description: `${label} copied` });
  }
  return (
    <button
      type="button"
      className="pv-sq at-copy"
      onClick={copy}
      aria-label={`Copy ${label}`}
    >
      <PvIcon name={copied ? "check" : "copy"} />
    </button>
  );
}

function Party({ wallet, name, testId, copyLabel }: { wallet: string; name?: string; testId: string; copyLabel: string }) {
  return (
    <div className="at-party">
      <AgentMark wallet={wallet} size={40} />
      <div className="at-party__b">
        {name ? <p className="at-party__n" data-testid="text-endorser-name">{name}</p> : null}
        <div className="at-party__w">
          <span className="rc-mono" data-testid={testId}>
            {wallet.slice(0, 16)}…{wallet.slice(-12)}
          </span>
          <CopyButton value={wallet} label={copyLabel} />
        </div>
      </div>
    </div>
  );
}

export default function EndorsementDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;

  const { data: att, isLoading, isError } = useQuery<EndorsementDetail>({
    queryKey: ["/v1/endorsements", id],
    queryFn: () => fetch(`/v1/endorsements/${id}`).then((r) => {
      if (!r.ok) throw new Error("Not found");
      return r.json();
    }),
    retry: false,
  });

  if (isLoading) return <RecordLoading label="Loading endorsement…" />;

  if (isError || !att) {
    return (
      <RecordMissing
        title="Endorsement unavailable"
        text="No endorsement is available for this ID."
        action={
          <Link href="/rankings" className="pv-btn pv-btn--line">
            <span className="zo-t">Open rankings</span>
          </Link>
        }
      />
    );
  }

  const domainLabel = DOMAIN_LABELS[att.domain] ?? DOMAIN_LABELS.other;
  const isActive = att.status === "active" && (!att.expires_at || new Date(att.expires_at) > new Date());
  const isExpired = att.expires_at && new Date(att.expires_at) <= new Date() && att.status === "active";
  const isRevoked = att.status === "revoked";

  const steps: TimelineStep[] = [
    { label: "Issued", detail: format(new Date(att.created_at), "PPP"), state: "done" },
  ];
  if (att.revoked_at) {
    steps.push({ label: "Revoked", detail: format(new Date(att.revoked_at), "PPP"), state: "done" });
  } else if (att.expires_at) {
    steps.push({
      label: isExpired ? "Expired" : "Expires",
      detail: format(new Date(att.expires_at), "PPP"),
      state: isExpired ? "done" : "off",
    });
  } else {
    steps.push({ label: "Expires", detail: "No expiry date", state: "off" });
  }
  steps.push({
    label: "Status",
    detail: isRevoked ? "Revoked" : isExpired ? "Expired" : "Active endorsement",
    state: isActive ? "done" : "off",
  });

  return (
    <div className="rc-page">
      <PublicSiteHeader />

      <main id="main-content" tabIndex={-1}>
        <header className="rc-hero" data-testid="card-endorsement-hero">
          <div className="rc-wrap">
            <div className="rc-hero__in">
              <div>
                <div className="pv-eyebrow">Endorsement</div>
                <h1 className="pv-display rc-hero__t" data-testid="text-endorsement-title">{att.title}</h1>
                {att.description && (
                  <p className="pv-lede rc-hero__p">{att.description}</p>
                )}
                <div className="rc-hero__tags">
                  <span className="pv-tag pv-tag--ink"><span className="zo-t">{domainLabel}</span></span>
                  <span className="pv-tag pv-tag--q"><span className="zo-t">{att.framework}</span></span>
                </div>
              </div>
              <div className="rc-hero__side">
                <div className="at-stamp">
                  {isRevoked ? (
                    <StatusIndicator status="failed" className="inline-flex items-center gap-1.5 rounded-md border border-current/30 bg-current/10 px-2.5 py-1 text-xs font-semibold" data-testid="endorsement-revoked">
                      Revoked
                    </StatusIndicator>
                  ) : isExpired ? (
                    <StatusIndicator status="warning" className="inline-flex items-center gap-1.5 rounded-md border border-current/30 bg-current/10 px-2.5 py-1 text-xs font-semibold" data-testid="endorsement-expired">
                      Expired
                    </StatusIndicator>
                  ) : (
                    <StatusIndicator status="verified" className="inline-flex items-center gap-1.5 rounded-md border border-current/30 bg-current/10 px-2.5 py-1 text-xs font-semibold" data-testid="endorsement-active">
                      <PvIcon name="record" />
                      Active endorsement
                    </StatusIndicator>
                  )}
                </div>
                <span className="rc-hero__id">Endorsement · {att.id.slice(0, 8)}</span>
              </div>
            </div>
            <RecordTimeline label="Endorsement status" steps={steps} />
          </div>
        </header>

        <div className="rc-wrap">
          <div className="rc-body">
            <article className="rc-doc">
              <div className="rc-doc__head">
                <span className="zo-t">§ Endorser and recipient</span>
                <span className="zo-t">{domainLabel}</span>
              </div>

              <RecordRow title="Endorser" caption="Vouches for the agent" testId="card-endorser">
                <Party wallet={att.endorser_wallet} name={att.endorser_name} testId="text-endorser-wallet" copyLabel="Endorser wallet" />
              </RecordRow>

              <div className="at-arrow" aria-hidden="true"><span>endorses</span></div>

              <RecordRow title="Endorsed agent" caption="Receives the endorsement" testId="card-subject">
                <Party wallet={att.subject_wallet} testId="text-subject-wallet" copyLabel="Agent wallet" />
                <Link href={`/agent/${att.subject_wallet}`} className="pv-btn pv-btn--line pv-btn--sm" style={{ marginTop: 14 }}>
                  <span className="zo-t">View profile</span>
                  <PvIcon name="external" />
                </Link>
              </RecordRow>

              <RecordRow title="Timeline" caption="Validity period" testId="card-timeline">
                <dl className="at-kv">
                  <div>
                    <dt>Issued</dt>
                    <dd>
                      {format(new Date(att.created_at), "PPP")}
                      <span className="at-kv__rel">({formatDistanceToNow(new Date(att.created_at), { addSuffix: true })})</span>
                    </dd>
                  </div>
                  {att.expires_at && (
                    <div>
                      <dt>Expires</dt>
                      <dd className={isExpired ? "at-bad" : ""}>
                        {format(new Date(att.expires_at), "PPP")}
                        {!isExpired && (
                          <span className="at-kv__rel">({formatDistanceToNow(new Date(att.expires_at), { addSuffix: true })})</span>
                        )}
                      </dd>
                    </div>
                  )}
                  {att.revoked_at && (
                    <div>
                      <dt>Revoked</dt>
                      <dd className="at-bad">{format(new Date(att.revoked_at), "PPP")}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Endorsement ID</dt>
                    <dd className="at-kv__id">
                      <span className="rc-mono" data-testid="text-endorsement-id">{att.id}</span>
                      <CopyButton value={att.id} label="Endorsement ID" />
                    </dd>
                  </div>
                </dl>
              </RecordRow>
            </article>

            <aside className="rc-side" aria-label="Track Record contribution">
              {isActive ? (
                <section className="rc-check at-impact" data-testid="card-track-record-impact">
                  <div className="rc-check__head">
                    <PvIcon name="rank" />
                    <h2 className="zo-t">Up to 5 points per endorsement</h2>
                  </div>
                  <p className="rc-check__p">
                    An endorser needs a public profile and three eligible final records. Its score sets the weight. The top three endorsements can contribute 15 points in total. Reciprocal rings receive half weight.
                  </p>
                </section>
              ) : (
                <section className="rc-check">
                  <div className="rc-check__head">
                    <PvIcon name="rank" />
                    <h2 className="zo-t">No points awarded</h2>
                  </div>
                  <p className="rc-check__p">
                    {isRevoked ? "A revoked" : "An expired"} endorsement contributes zero points.
                  </p>
                </section>
              )}
              <div className="rc-actions">
                <Link href={`/endorser/${att.endorser_wallet}`} className="pv-btn pv-btn--ghost">
                  <span className="zo-t">Endorser profile</span>
                </Link>
              </div>
            </aside>
          </div>
          <div className="rc-foot">
            <p>Inspect both profiles to see the endorsement in context.</p>
            <p>ID · {att.id}</p>
          </div>
        </div>
      </main>
      <PublicSiteFooter />
    </div>
  );
}
