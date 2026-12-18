import { CATEGORY_LABELS, gradeClasses } from "@/lib/agent-labels";
import { type CalibrationData } from "@/lib/calibration";
import { ComparisonOutcomes } from "@/components/pv/comparison-outcomes";
import { useQuery, useQueries } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { AgentMark } from "@/components/pv/agent-mark";
import { useEffect } from "react";

interface CompareAgent {
  walletAddress: string;
  agentName: string | null;
  agentCategory: string | null;
  agentDescription: string | null;
  agentWebsite: string | null;
  score: number;
  grade: string;
  anchors_total: number;
  anchors_30d: number;
  active_weeks_12: number;
  activeEndorsements: number;
  components: { alignment: number };
  penalties: { mismatch: number };
  first_anchor_at: string | null;
  last_anchor_at: string | null;
}

interface CompareResponse {
  agents: CompareAgent[];
}


const CHART_COLORS = [
  "hsl(var(--primary))",
  "hsl(var(--chart-3))",
  "hsl(var(--status-verified))",
  "hsl(var(--foreground))",
  "hsl(var(--chart-5))",
  "hsl(var(--chart-4))",
];


function formatDate(dateStr: string | null): string {
  if (!dateStr) return "N/A";
  return new Date(dateStr).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function HighlightCell({ value, isMax, format }: { value: string | number; isMax: boolean; format?: "number" }) {
  const display = format === "number" ? Number(value).toLocaleString() : value;
  return (
    <span className={isMax ? "text-[hsl(var(--status-verified))] font-semibold" : ""}>
      {display}
    </span>
  );
}

function comparisonRows(agents: CompareAgent[]) {
  const metrics = [
    ["Track Record", "score"], ["Records", "anchors_total"], ["Last 30 days", "anchors_30d"],
    ["Active weeks (last 12)", "active_weeks_12"], ["Endorsements", "activeEndorsements"],
  ] as const;
  const rows: { label: string; render: (agent: CompareAgent, idx: number) => JSX.Element }[] = [
    {
      label: "Agent Name",
      render: (agent) => (
        <Link href={`/agent/${agent.walletAddress}`}>
          <span className="hover:underline cursor-pointer font-medium underline-offset-2">
            {agent.agentName || agent.walletAddress.slice(0, 12) + "..."}
          </span>
        </Link>
      ),
    },
    {
      label: "Category",
      render: (agent) => (
        <span>
          {agent.agentCategory ? CATEGORY_LABELS[agent.agentCategory] || agent.agentCategory : "N/A"}
        </span>
      ),
    },
    {
      label: "Grade",
      render: (agent) => (
        <Badge variant="outline" className={gradeClasses[agent.grade] || gradeClasses.New}>
          {agent.grade}
        </Badge>
      ),
    },
    ...metrics.map(([label, key]) => {
      const values = agents.map(agent => agent[key]);
      const maximum = Math.max(...values);
      const distinguish = Math.min(...values) !== maximum;
      return { label, render: (agent: CompareAgent) =>
        <HighlightCell value={key === "active_weeks_12" ? `${agent[key]} weeks` : agent[key]}
          isMax={distinguish && agent[key] === maximum} format={key === "active_weeks_12" ? undefined : "number"} /> };
    }),
    {
      label: "Alignment",
      render: agent => <span>{agent.components.alignment} / 10 pts</span>,
    },
    {
      label: "Mismatch penalty",
      render: agent => <span>{agent.penalties.mismatch} pts</span>,
    },
    {
      label: "Member Since",
      render: (agent) => <span>{formatDate(agent.first_anchor_at)}</span>,
    },
    {
      label: "Last Active",
      render: (agent) => <span>{formatDate(agent.last_anchor_at)}</span>,
    },
  ];
  return rows;
}

function ComparisonNotice({ message, failed }: { message: string; failed?: boolean }) {
  return (
    <div className="pv-page pv-folio pv-sheet">
      <PublicSiteHeader paper />
      <main id="main-content" tabIndex={-1} className="cmp-empty">
        <div className="cmp-empty__card">
          <svg viewBox="0 0 120 64" className="cmp-empty__art" aria-hidden="true">
            <rect x="8" y="14" width="40" height="40" className="cmp-empty__a" />
            <rect x="72" y="14" width="40" height="40" className={failed ? "cmp-empty__b is-bad" : "cmp-empty__b"} />
            <path d="M48 34h24" className="cmp-empty__ln" />
            <text x="60" y="30" textAnchor="middle" className="cmp-empty__vs">vs</text>
          </svg>
          <p role="alert" className="cmp-empty__t">{message}</p>
          <p className="cmp-empty__p">Pick agents on the rankings page and press Compare.</p>
          <Link href="/rankings" className="pv-btn pv-btn--line">
            <ArrowLeft /><span className="zo-t">Back to rankings</span>
          </Link>
        </div>
      </main>
      <PublicSiteFooter />
    </div>
  );
}

export default function AgentComparePage() {
  const params = new URLSearchParams(window.location.search);
  const walletsParam = params.get("wallets") || "";
  const wallets = walletsParam.split(",").filter(Boolean);

  useEffect(() => {
    document.title = "Agent Comparison | Kallido";
  }, []);

  const { data, isLoading, error } = useQuery<CompareResponse>({
    queryKey: ["/v1/agents/compare", walletsParam],
    queryFn: async () => {
      const res = await fetch(`/v1/agents/compare?wallets=${encodeURIComponent(walletsParam)}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch comparison data");
      return res.json();
    },
    enabled: wallets.length >= 2,
  });

  const calibrationQueries = useQueries({
    queries: wallets.map((wallet) => ({
      queryKey: ["/v1/calibration", wallet],
      queryFn: async (): Promise<CalibrationData> => {
        const res = await fetch(`/v1/calibration/${encodeURIComponent(wallet)}`, {
          credentials: "include",
        });
        if (!res.ok) throw new Error("Failed to fetch calibration");
        return res.json();
      },
      enabled: wallets.length >= 2 && !!data,
      staleTime: 30_000,
    })),
  });

  if (wallets.length < 2) return <ComparisonNotice message="Choose two or more agents." />;

  if (isLoading) {
    return (
      <div className="pv-page pv-folio pv-sheet" data-route-loading="">
        <PublicSiteHeader paper />
        <main id="main-content" tabIndex={-1} className="cmp-empty">
          <div className="cmp-empty__card">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--pv-accent)]" />
            <p className="cmp-empty__p">Loading comparison…</p>
          </div>
        </main>
      </div>
    );
  }

  if (error || !data?.agents?.length) {
    return <ComparisonNotice failed message="Check the selected wallet addresses. One or more agents could not be found." />;
  }

  const agents = data.agents;

  const rows = comparisonRows(agents);
  const calibrationByWallet = new Map(
    wallets.map((wallet, index) => [wallet, calibrationQueries[index]])
  );

  const calibrationLoading = calibrationQueries.some(q => q.isLoading);

  return (
    <div className="pv-page pv-folio pv-sheet">
      <PublicSiteHeader paper />

      <main id="main-content" tabIndex={-1} className="max-w-7xl mx-auto px-4 py-6 flex flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Comparing {agents.length} Agents</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b">
                  <th className="text-left py-3 px-3 font-medium text-muted-foreground min-w-[140px]">Metric</th>
                  {agents.map((agent) => (
                    <th key={agent.walletAddress} className="text-left py-3 px-3 font-medium min-w-[160px]">
                      <span className="flex items-center gap-2.5">
                        <AgentMark wallet={agent.walletAddress} size={26} />
                        <span className="min-w-0 truncate">{agent.agentName || agent.walletAddress.slice(0, 10) + "..."}</span>
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.label} className="border-b last:border-0">
                    <td className="py-3 px-3 font-medium text-muted-foreground">{row.label}</td>
                    {agents.map((agent, idx) => (
                      <td key={agent.walletAddress} className="py-3 px-3" data-testid={`cell-${row.label.toLowerCase().replace(/\s/g, "-")}-${agent.walletAddress}`}>
                        {row.render(agent, idx)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Calibration Comparison</CardTitle>
          </CardHeader>
          <CardContent>
            {calibrationLoading ? (
              <div className="flex items-center gap-2 text-muted-foreground text-sm py-6 justify-center">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading calibration data…
              </div>
            ) : (
              <div className="flex flex-col gap-6">
                <ComparisonOutcomes columns={agents.map((agent, index) => ({
                  wallet: agent.walletAddress, name: agent.agentName, color: CHART_COLORS[index % CHART_COLORS.length],
                  data: calibrationByWallet.get(agent.walletAddress)?.data,
                }))} />
                <p className="text-xs text-muted-foreground">
                  Subtract the outcome score from the stated confidence. A mean near zero indicates close calibration. Positive gaps indicate overconfidence and negative gaps indicate underconfidence.
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </main>
      <PublicSiteFooter paper />
    </div>
  );
}
