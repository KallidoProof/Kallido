import type { PublicTrackRecord } from "@shared/track-record";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { formatHash, copyToClipboard } from "@/lib/hashUtils";
import { format } from "date-fns";
import { Link } from "wouter";
import type { Anchor } from "@shared/schema";
import { ApiKeysSection } from "@/components/api-keys-section";
import { StatusIndicator } from "@/components/status-indicator";
import { PvIcon, PvMark } from "@/components/pv/icons";
import { AgentMark } from "@/components/pv/agent-mark";
import { CabinetBar, CabinetPanel, CabinetStat } from "@/components/cabinet-home-kit";

function TrackRecordBadgeSection({ wallet, isPublic }: { wallet: string; isPublic: boolean }) {
  const { toast } = useToast();
  const previewUrl = `${typeof window !== "undefined" ? window.location.origin : "https://kallido.xyz"}/badge/agent/${wallet}.svg`;
  const canonicalOrigin = "https://kallido.xyz";
  const snippetBadgeUrl = `${canonicalOrigin}/badge/agent/${wallet}.svg`;
  const snippetLinkUrl = `${canonicalOrigin}/agent/${wallet}`;
  const markdownSnippet = `[![Kallido Track Record](${snippetBadgeUrl})](${snippetLinkUrl})`;
  const scriptSnippet = `<script src="${canonicalOrigin}/widget/agent/${wallet}.js"></script>`;

  const handleCopy = async (text: string, label: string) => {
    const success = await copyToClipboard(text);
    if (success) {
      toast({ title: "Copied!", description: `${label} copied to clipboard` });
    }
  };

  return (
    <CabinetPanel
      num="03"
      icon="record"
      title="Track Record badge"
      description="Embed the current score in a README or on your site."
      testId="card-track-record-badge"
    >
      {!isPublic ? (
        <div className="ch-note">
          <PvIcon name="lock" />
          <p>
            Publish your profile to enable its badge.{" "}
            <Link href="/settings" className="ch-inline-link">
              Open profile settings.
            </Link>
          </p>
        </div>
      ) : (
        <>
          <div className="ch-field">
            <p className="ch-k">Live preview</p>
            <div className="ch-badge-preview">
              <img src={previewUrl} alt="Kallido Track Record badge" data-testid="img-track-record-badge-preview" />
            </div>
          </div>

          <div className="ch-field">
            <p className="ch-k">Markdown — GitHub README</p>
            <div className="ch-snippet">
              <code>{markdownSnippet}</code>
              <button
                type="button"
                className="pv-sq"
                onClick={() => handleCopy(markdownSnippet, "Markdown snippet")}
                aria-label="Copy Markdown snippet"
              >
                <PvIcon name="copy" />
              </button>
            </div>
          </div>

          <div className="ch-field">
            <p className="ch-k">HTML widget — websites &amp; docs</p>
            <div className="ch-snippet">
              <code>{scriptSnippet}</code>
              <button
                type="button"
                className="pv-sq"
                onClick={() => handleCopy(scriptSnippet, "Script tag")}
                aria-label="Copy script tag"
              >
                <PvIcon name="copy" />
              </button>
            </div>
          </div>
        </>
      )}
    </CabinetPanel>
  );
}

function OnboardingCard({ anchors, isPublicProfile, onDismiss }: { anchors: Anchor[] | undefined; isPublicProfile: boolean; onDismiss: () => void }) {
  const recordCount = anchors?.length || 0;
  const hasFirstRecord = recordCount > 0;
  const hasPublicRecord = anchors?.some(c => c.isPublic) || false;

  const steps = [
    {
      number: 1,
      title: "Connect wallet",
      description: "Your wallet is signed in",
      completed: true,
      action: null,
    },
    {
      number: 2,
      title: "Anchor a first file",
      description: "Choose a file to hash on this device.",
      completed: hasFirstRecord,
      action: hasFirstRecord ? null : { href: "/anchor", label: "Anchor now" },
    },
    {
      number: 3,
      title: "Inspect the entry",
      description: "Check its status and download a record sheet.",
      completed: hasFirstRecord && hasPublicRecord,
      action: hasFirstRecord ? { href: `/record/${anchors?.[0]?.id}`, label: "Open record" } : null,
    },
    {
      number: 4,
      title: "Publish your agent profile",
      description: "Public profiles are eligible for the agent rankings.",
      completed: isPublicProfile,
      action: isPublicProfile ? null : { href: "/settings", label: "Open settings" },
    },
  ];

  const completedCount = steps.filter(s => s.completed).length;

  return (
    <section className="ch-onboard">
      <div className="ch-onboard__head">
        <div className="ch-onboard__title">
          <span className="ch-panel__ic" aria-hidden="true"><PvIcon name="verify" /></span>
          <div>
            <h2 className="ch-panel__t">Getting Started</h2>
            <p className="ch-panel__d">{completedCount} of {steps.length} steps completed</p>
          </div>
        </div>
        <div className="ch-onboard__progress" aria-hidden="true">
          {steps.map((s) => <span key={s.number} className={s.completed ? "is-done" : undefined} />)}
        </div>
        <button type="button" className="pv-sq" onClick={onDismiss} aria-label="Dismiss getting started">
          <PvIcon name="close" />
        </button>
      </div>

      <ol className="ch-steps">
        {steps.map((step) => (
          <li
            key={step.number}
            className={`ch-step${step.completed ? " is-done" : ""}`}
          >
            <div className="ch-step__top">
              <span className="ch-step__n" aria-hidden="true">
                {step.completed ? <PvIcon name="check" /> : <span className="zo-t">{step.number}</span>}
              </span>
              <span className="ch-step__t">{step.title}</span>
            </div>
            <p className="ch-step__d">{step.description}</p>
            {step.action && !step.completed && (
              <Link href={step.action.href} className="pv-btn pv-btn--line pv-btn--sm ch-step__btn">
                <span className="zo-t">{step.action.label}</span>
                <span className="pv-arr">→</span>
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function Dashboard() {
  const { toast } = useToast();
  const { user, isLoading: authLoading, isAuthenticated, logout } = useWalletAuth();
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => {
    return localStorage.getItem("onboarding_dismissed") === "true";
  });
  const [showOnboarding, setShowOnboarding] = useState(false);

  const { data: anchors, isLoading: recordsLoading } = useQuery<Anchor[]>({
    queryKey: ["/api/anchors"],
    enabled: isAuthenticated,
  });

  const { data: authData } = useQuery<{ isAdmin?: boolean }>({
    queryKey: ["/api/auth/me"],
    enabled: isAuthenticated,
  });
  void authData;

  const { data: trackRecord } = useQuery<PublicTrackRecord>({
    queryKey: ["/v1/track-record/preview", user?.walletAddress],
    enabled: isAuthenticated && !!user?.walletAddress,
    queryFn: async () => {
      const response = await fetch("/v1/track-record/preview", { credentials: "include" });
      if (!response.ok) throw new Error("Track Record unavailable");
      return response.json();
    },
  });

  const recordCount = anchors?.length || 0;
  const shouldShowOnboarding = (!onboardingDismissed && recordCount < 2) || showOnboarding;

  const handleDismissOnboarding = () => {
    setOnboardingDismissed(true);
    setShowOnboarding(false);
    localStorage.setItem("onboarding_dismissed", "true");
  };

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      return;
    }
  }, [isAuthenticated, authLoading]);

  if (authLoading || recordsLoading) {
    return (
      <div className="ch-page ch-loading" aria-busy="true">
        <PvMark className="ch-loading__mark" />
        <span className="ch-loading__bar" aria-hidden="true"><span /></span>
        <p className="pv-mono-caps">Loading records…</p>
      </div>
    );
  }

  async function handleCopy(hash: string) {
    const copied = await copyToClipboard(hash);
    toast(copied ? { title: "Copied!", description: "Hash copied to clipboard" }
      : { title: "Copy failed", description: "Please copy the hash manually.", variant: "destructive" });
  }

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "confirmed":
         return <StatusIndicator status="verified" badgeVariant="outline" className="border-current/40 bg-current/10"><span className="zo-t">Verified</span></StatusIndicator>;
      case "pending":
         return <StatusIndicator status="pending" badgeVariant="outline" className="border-current/40 bg-current/10"><span className="zo-t">Pending</span></StatusIndicator>;
      case "failed":
        return <StatusIndicator status="failed" badgeVariant="outline" className="border-current/40 bg-current/10"><span className="zo-t">Failed</span></StatusIndicator>;
      default:
        return <Badge variant="secondary">{status}</Badge>;
    }
  };

  const confirmedCount = anchors?.filter((c) => c.chainStatus === "confirmed").length ?? 0;
  const inFlightCount = anchors?.filter((c) => (c.chainStatus || "pending") === "pending").length ?? 0;
  const publicCount = anchors?.filter((c) => c.isPublic).length ?? 0;
  const wallet = user?.walletAddress ?? "";

  return (
    <div className="ch-page">
      <CabinetBar>
        <Link href="/rankings" className="pv-lk">Rankings</Link>
        <Link href="/explorer?tab=metrics" className="pv-lk">Stats</Link>
        <Link href="/fleet/overview" className="pv-lk">Fleet</Link>
        <Link href="/settings" className="pv-lk">Settings</Link>
        <button type="button" className="pv-btn pv-btn--ghost pv-btn--sm" onClick={() => logout()}>
          <span className="zo-t">Log out</span>
        </button>
      </CabinetBar>

      <main id="main-content" className="ch-main">
        <header className="ch-hero">
          <div className="ch-wrap ch-hero__in">
            <div>
              <div className="pv-eyebrow">Account overview</div>
              <h1 className="pv-display ch-hero__t">
                Your records{user?.firstName ? `, ${user.firstName}` : ""}
              </h1>
              <p className="pv-lede ch-hero__p">
                Check earlier entries or anchor a new fingerprint.
              </p>
            </div>
            <div className="ch-hero__side">
              {wallet ? (
                <div className="ch-wallet" title={wallet}>
                  <AgentMark wallet={wallet} size={34} />
                  <div className="ch-wallet__b">
                    <span className="ch-k">Signed-in wallet</span>
                    <span className="ch-wallet__a">{wallet.slice(0, 6)}…{wallet.slice(-4)}</span>
                  </div>
                </div>
              ) : null}
              {!shouldShowOnboarding && (
                <button type="button" className="pv-btn pv-btn--ghost pv-btn--sm" onClick={() => setShowOnboarding(true)}>
                  <span className="zo-t">Resume setup</span>
                </button>
              )}
            </div>
          </div>
        </header>

        <div className="ch-wrap ch-body">
          {shouldShowOnboarding && (
            <OnboardingCard anchors={anchors} isPublicProfile={user?.isPublicProfile || false} onDismiss={handleDismissOnboarding} />
          )}

          <section className="ch-strip" aria-label="Record summary">
            <CabinetStat value={anchors?.length || 0} label="records" icon="decision" valueTestId="text-total-anchors" />
            <CabinetStat value={confirmedCount} label="Verified" icon="verify" tone="ok" />
            <CabinetStat value={inFlightCount} label="Pending" icon="clock" tone="warn" />
            <CabinetStat value={publicCount} label="Public records" icon="explorer" />
            {trackRecord && <CabinetStat value={trackRecord.score} label={`Track Record · ${trackRecord.grade}`} icon="rank" />}
            <div className="ch-strip__actions">
              <Link href="/anchor" className="pv-btn pv-btn--accent" data-testid="button-anchor-new">
                <PvIcon name="anchor" />
                <span className="zo-t">Anchor a file</span>
              </Link>
              <Link href="/credits" className="pv-btn pv-btn--line">
                <PvIcon name="coins" />
                <span className="zo-t">Buy credits</span>
              </Link>
            </div>
          </section>

          <div className="ch-grid">
            <CabinetPanel num="01" icon="decision" title="File records" description={`${recordCount} on record · newest first`}>
              {anchors && anchors.length > 0 ? (
                <ul className="ch-records">
                  {anchors.map((record) => (
                    <li key={record.id} className="ch-record">
                      <div className="ch-record__main">
                        <div className="ch-record__top">
                          <h3 className="ch-record__name" data-testid={`text-name-${record.id}`}>
                            {record.name}
                          </h3>
                          {getStatusBadge(record.chainStatus || "pending")}
                        </div>
                        <div className="ch-record__meta">
                          <span className="ch-record__hash">
                            <span>{formatHash(record.hash, 24)}</span>
                            <button
                              type="button"
                              className="ch-copy"
                              onClick={() => handleCopy(record.hash)}
                              aria-label="Copy file hash"
                            >
                              <PvIcon name="copy" />
                            </button>
                          </span>
                          <span className="ch-record__date">
                            {record.createdAt ? format(new Date(record.createdAt), "MM/dd/yyyy 'at' HH:mm") : "Unknown date"}
                          </span>
                        </div>
                      </div>
                      <div className="ch-record__actions">
                        {record.txUrl && (
                          <a
                            href={record.txUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="pv-btn pv-btn--ghost pv-btn--sm"
                          >
                            <PvIcon name="external" />
                            <span className="zo-t ch-only-wide">View on blockchain</span>
                            <span className="zo-t ch-only-narrow">Blockchain</span>
                          </a>
                        )}
                        {record.isPublic && (
                          <Link
                            href={`/record/${record.id}`}
                            className="pv-btn pv-btn--ghost pv-btn--sm"
                            data-testid={`button-view-record-${record.id}`}
                          >
                            <PvIcon name="verify" />
                            <span className="zo-t ch-only-wide">Open record</span>
                            <span className="zo-t ch-only-narrow">Record</span>
                          </Link>
                        )}
                        <a
                          href={`/v1/records/${record.id}/sheet.pdf`}
                          download
                          className="pv-btn pv-btn--line pv-btn--sm"
                          data-testid={`button-download-record-${record.id}`}
                        >
                          <PvIcon name="download" />
                          <span className="zo-t ch-only-wide">Record sheet</span>
                          <span className="zo-t ch-only-narrow">PDF</span>
                        </a>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ch-empty">
                  <span className="ch-empty__ic" aria-hidden="true"><PvIcon name="anchor" /></span>
                  <h3 className="ch-empty__t">No records yet</h3>
                  <p className="ch-empty__p">Choose a local file to create the first entry.</p>
                  <Link href="/anchor" className="pv-btn pv-btn--accent" data-testid="button-anchor-first">
                    <PvIcon name="anchor" />
                    <span className="zo-t">Anchor my first file</span>
                  </Link>
                </div>
              )}
            </CabinetPanel>

            <div className="ch-side">
              <ApiKeysSection />

              {user?.walletAddress && (
                <TrackRecordBadgeSection
                  wallet={user.walletAddress}
                  isPublic={user?.isPublicProfile ?? false}
                />
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
