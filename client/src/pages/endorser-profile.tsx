import type { IssuedEndorsement } from "@/lib/agent-labels";
import { MAX_RECORD_SCORE } from "@shared/track-record";
import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, BadgeCheck, Award, Users, Calendar, ExternalLink, ShieldCheck, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatusIndicator } from "@/components/status-indicator";
import { Button } from "@/components/ui/button";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { formatDistanceToNow } from "date-fns";

interface EndorserProfile {
  score: number | null;
  grade: string | null;
  endorserWallet: string;
  endorser_name: string | null;
  activeCount: number;
  revokedCount: number;
  domainCount: number;
  agentsEndorsed: number;
  firstIssuedAt: string | null;
  lastIssuedAt: string | null;
  endorsements: IssuedEndorsement[];
}

const DOMAIN_STYLES: Record<string, { color: string; label: string }> = {
  healthcare: { color: "bg-destructive/10 text-destructive border-destructive/25", label: "Healthcare" },
  finance:    { color: "ledger-state-warning border-current/30 bg-current/10", label: "Finance" },
  legal:      { color: "bg-accent text-accent-foreground border-border", label: "Legal" },
  security:   { color: "ledger-state-warning border-current/30 bg-current/10", label: "Security" },
  research:   { color: "bg-primary/10 text-primary border-primary/25", label: "Research" },
  other:      { color: "bg-muted text-muted-foreground border-border", label: "Other" },
};

function DomainTag({ domain, count }: { domain: string; count?: number }) {
  const { color, label } = DOMAIN_STYLES[domain] ?? DOMAIN_STYLES.other;
  return <span className={`pv-tag ${color}`}>
    <span className="zo-t">{label}</span>
    {count !== undefined && <strong className="zo-t">{count}</strong>}
  </span>;
}

export default function EndorserProfilePage() {
  const params = useParams<{ wallet: string }>();
  const wallet = params.wallet;

  const { data: endorser, isLoading, isError } = useQuery<EndorserProfile>({
    queryKey: ["/v1/endorsers", wallet],
    queryFn: () =>
      fetch(`/v1/endorsers/${wallet}`).then((r) => {
        if (!r.ok) throw new Error("Not found");
        return r.json();
      }),
    retry: false,
  });

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <Award className="h-10 w-10 text-primary animate-pulse" />
          <p className="text-muted-foreground text-sm">Loading endorser…</p>
        </div>
      </div>
    );
  }

  if (isError || !endorser) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <XCircle className="h-10 w-10 text-destructive" />
          <p className="text-muted-foreground">Endorser unavailable</p>
          <Button variant="outline" asChild>
            <Link href="/rankings">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to rankings
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  const activeEndorsements = endorser.endorsements.filter((a) => a.status === "active");
  const revokedEndorsements = endorser.endorsements.filter((a) => a.status === "revoked");

  const domainCounts = activeEndorsements.reduce<Record<string, number>>((acc, att) => {
    acc[att.domain] = (acc[att.domain] || 0) + 1;
    return acc;
  }, {});

  return (
    <div className="pv-page pv-folio pv-sheet min-h-screen">
      <PublicSiteHeader paper />

      <div className="max-w-4xl mx-auto px-4 py-8 space-y-6">
        <Card data-testid="card-endorser-header">
          <CardContent className="pt-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Award className="h-5 w-5 text-primary" />
                  <h1 className="text-xl font-bold" data-testid="text-endorser-name">
                    {endorser.endorser_name || "Endorser profile"}
                  </h1>
                </div>
                <p className="text-xs text-muted-foreground font-mono break-all" data-testid="text-endorser-wallet">
                  {endorser.endorserWallet}
                </p>
                {endorser.grade && <p>Track Record {endorser.score}/{MAX_RECORD_SCORE} · {endorser.grade}</p>}
                {endorser.firstIssuedAt && (
                  <p className="text-xs text-muted-foreground">
                    First endorsement{" "}
                    {formatDistanceToNow(new Date(endorser.firstIssuedAt), { addSuffix: true })}
                  </p>
                )}
              </div>
              <div className="flex flex-col items-end gap-2">
                <StatusIndicator status="verified" as="div" className="rounded-md border border-current/30 bg-current/10 px-3 py-1.5">
                  <ShieldCheck className="h-4 w-4" />
                  <span className="text-sm font-semibold">
                    {endorser.activeCount} active
                  </span>
                </StatusIndicator>
                {endorser.revokedCount > 0 && (
                  <StatusIndicator status="failed" className="text-xs" data-testid="endorser-revocations">
                    {endorser.revokedCount} revoked
                  </StatusIndicator>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="grid gap-4 sm:grid-cols-3">
          <Card data-testid="stat-agents-endorsed">
            <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
              <CardTitle className="text-xs font-medium text-muted-foreground">Agents endorsed</CardTitle>
              <Users className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold" data-testid="text-agents-endorsed">{endorser.agentsEndorsed}</div>
              <p className="text-xs text-muted-foreground">unique wallets</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
              <CardTitle className="text-xs font-medium text-muted-foreground">Domains covered</CardTitle>
              <BadgeCheck className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{endorser.domainCount}</div>
              <p className="text-xs text-muted-foreground">active domains</p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
              <CardTitle className="text-xs font-medium text-muted-foreground">Last issued</CardTitle>
              <Calendar className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-sm font-bold">
                {endorser.lastIssuedAt
                  ? formatDistanceToNow(new Date(endorser.lastIssuedAt), { addSuffix: true })
                  : "—"}
              </div>
              <p className="text-xs text-muted-foreground">most recent</p>
            </CardContent>
          </Card>
        </div>

        {Object.keys(domainCounts).length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Domain coverage</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2">
                {Object.entries(domainCounts).map(([domain, count]) =>
                  <DomainTag key={domain} domain={domain} count={count} />)}
              </div>
            </CardContent>
          </Card>
        )}

        {activeEndorsements.length > 0 && (
          <Card data-testid="card-active-endorsements">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2">
                <BadgeCheck className="h-4 w-4 text-primary" />
                Active endorsements
                <Badge variant="secondary" className="ml-auto text-xs">{activeEndorsements.length}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {activeEndorsements.map((att) => {
                  return (
                    <div
                      key={att.id}
                      data-testid={`row-endorsement-${att.id}`}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-md border bg-muted/20 p-3"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <DomainTag domain={att.domain} />
                          <span className="text-sm font-medium">
                            {att.title}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {att.framework}
                          {att.expires_at && (
                            <> · Expires {formatDistanceToNow(new Date(att.expires_at), { addSuffix: true })}</>
                          )}
                        </p>
                      </div>
                      <Button variant="ghost" size="sm" asChild>
                        <Link href={`/agent/${att.subject_wallet}`}>
                          <ExternalLink className="mr-1 h-3 w-3" />
                          Agent
                        </Link>
                      </Button>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        )}

        {revokedEndorsements.length > 0 && (
          <Card data-testid="card-revoked-endorsements">
            <CardHeader>
              <CardTitle className="text-base flex items-center gap-2 text-muted-foreground">
                <XCircle className="h-4 w-4" />
                Revoked endorsements
                <Badge variant="secondary" className="ml-auto text-xs">{revokedEndorsements.length}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-2">
                {revokedEndorsements.map((att) => {
                  return (
                    <div
                      key={att.id}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-md border bg-muted/10 p-3 opacity-60"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <DomainTag domain={att.domain} />
                          <span className="text-sm font-medium line-through">{att.title}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {att.framework}
                          {att.revoked_at && (
                            <> · Revoked {formatDistanceToNow(new Date(att.revoked_at), { addSuffix: true })}</>
                          )}
                        </p>
                      </div>
                      <Button variant="ghost" size="sm" asChild>
                        <Link href={`/agent/${att.subject_wallet}`}>
                          <ExternalLink className="mr-1 h-3 w-3" />
                          Agent
                        </Link>
                      </Button>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        )}

        {endorser.endorsements.length === 0 && (
          <Card data-testid="card-no-endorsements">
            <CardContent className="py-12 text-center">
              <Award className="h-10 w-10 text-muted-foreground/40 mx-auto mb-3" />
              <p className="text-muted-foreground">No endorsements yet</p>
            </CardContent>
          </Card>
        )}
      </div>
      <PublicSiteFooter paper />
    </div>
  );
}
