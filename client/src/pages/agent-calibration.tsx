import { CalibrationMetrics, CalibrationTrend, BiasMeter } from "@/components/pv/calibration-summary";
import { OutcomeHistory } from "@/components/pv/outcome-history";
import { useCalibrationExport, type CalibrationData } from "@/lib/calibration";
import { CalibrationSeries, type CalibrationPoint } from "@/components/pv/calibration-series";
import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { Target, TrendingUp, Download } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";

const N_OPTIONS = [
  { value: 50,  label: "Last 50" },
  { value: 100, label: "Last 100" },
  { value: 200, label: "Last 200" },
];

function calibrationView(wallet: string, data?: CalibrationData) {
  const { pending_outcome_count: pendingCount = 0, calibration: cal, agent_name, wallet_address, time_series = [], calibration_trend: trend } = data ?? {};
  const agentDisplayName = agent_name || (wallet ? wallet.slice(0, 12) + "…" : "Agent");
  const reversedPoints = [...time_series].reverse();
  const middle = Math.floor(reversedPoints.length / 2);
  const mean = (points: CalibrationPoint[]) => points.reduce((sum, point) => sum + point.confidence_gap, 0) / points.length;
  const gapTrend = middle < 3 ? null : mean(reversedPoints.slice(middle)) - mean(reversedPoints.slice(0, middle));
  return { pendingCount, cal, wallet_address, trend, agentDisplayName, reversedPoints, gapTrend };
}

export default function AgentCalibrationPage() {
  const params = useParams<{ wallet: string }>();
  const wallet = params.wallet;
  const [n, setN] = useState(50);
  const { downloading, downloadCsv } = useCalibrationExport(wallet);
  const { walletAddress, isAuthenticated } = useWalletAuth();

  const { data, isLoading, isError } = useQuery<CalibrationData>({
    queryKey: ["/v1/calibration", wallet, n],
    queryFn: () =>
      fetch(`/v1/calibration/${wallet}?n=${n}`).then((r) => {
        if (!r.ok) throw new Error("calibration_fetch_failed");
        return r.json();
      }),
    enabled: !!wallet,
  });


  const { pendingCount, cal, wallet_address, trend, agentDisplayName, reversedPoints, gapTrend } = calibrationView(wallet, data);
  const isOwner = isAuthenticated && !!wallet_address && walletAddress === wallet_address;

  return (
    <div className="pv-page pv-folio pv-sheet">
      <PublicSiteHeader paper />

      <div className="container mx-auto max-w-4xl py-10 space-y-6">
        {isLoading && <p className="py-16 text-center" role="status">Loading calibration…</p>}

        {(isError || (!isLoading && !data)) && (
          <Card>
            <CardContent className="flex flex-col items-center gap-4 py-16">
              <Target className="h-12 w-12 text-muted-foreground/40" />
              <div className="text-center">
                <p className="font-semibold">Calibration data not found</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  No outcomes reported for this agent.
                </p>
              </div>
              <Button asChild variant="outline">
                <Link href={`/agent/${wallet}`}>Back to profile</Link>
              </Button>
            </CardContent>
          </Card>
        )}

        {data && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold">
                  Calibration dashboard
                </h1>
                <p className="text-sm text-muted-foreground mt-0.5" data-testid="profile-display-name">
                  {agentDisplayName}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {isOwner && pendingCount > 0 && (
                  <span
                    className="ledger-tag ledger-tag--pending"
                    data-testid="cal-awaiting-outcome"
                  >
                    {pendingCount} record{pendingCount !== 1 ? "s" : ""} awaiting an outcome
                  </span>
                )}
                <div className="flex items-center gap-1">
                  {N_OPTIONS.map(({ value, label }) => <button key={value} type="button" aria-pressed={n === value}
                    className={`pv-btn pv-btn--sm ${n === value ? "pv-btn--accent" : "pv-btn--line"}`} onClick={() => setN(value)}><span className="zo-t">{label}</span></button>)}
                </div>
                <Button size="sm" variant="outline" onClick={downloadCsv} disabled={downloading}>
                  <Download className="mr-2 h-3.5 w-3.5" />
                  Export CSV
                </Button>
              </div>
            </div>

            {(!cal || data.outcome_count === 0) && (
              <Card>
                <CardContent className="flex flex-col items-center gap-3 py-14">
                  <Target className="h-10 w-10 text-muted-foreground/40" />
                  <p className="text-sm text-muted-foreground">The first reported outcome will appear here.</p>
                  <p className="text-xs text-muted-foreground max-w-sm text-center">
                    Use the <code className="rounded bg-muted px-1 py-0.5">record_outcome</code> tool or REST endpoint to compare forecasts with results.
                  </p>
                </CardContent>
              </Card>
            )}

            {cal && data.outcome_count > 0 && (
              <>
                <CalibrationMetrics summary={cal} count={data.outcome_count} />
                <CalibrationTrend trend={trend ?? null} />
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center justify-between gap-2 text-base flex-wrap">
                      <span className="flex items-center gap-2">
                        <Target className="h-4 w-4" />
                        Confidence gap over time
                      </span>
                      <div className="flex items-center gap-3 text-xs font-normal text-muted-foreground">
                        {gapTrend !== null && (
                          <span className={`flex items-center gap-1 ${Math.abs(gapTrend) < 0.01 ? "" : gapTrend > 0 ? "text-[hsl(var(--status-pending))]" : "text-[hsl(var(--status-verified))]"}`}>
                            {Math.abs(gapTrend) < 0.01 ? "Stable" : gapTrend > 0 ? "Worsening" : "Improving"} trend
                          </span>
                        )}
                        <span className="flex items-center gap-2">
                          <span className="inline-flex h-2 w-2 rounded-full bg-[var(--pv-warn)]" /> overconfident
                          <span className="inline-flex h-2 w-2 rounded-full bg-[var(--pv-accent)]" /> underconfident
                          <span className="inline-flex h-2 w-2 rounded-full bg-[hsl(var(--status-verified))]" /> calibrated
                        </span>
                      </div>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <CalibrationSeries points={reversedPoints} />
                    <BiasMeter thresholds value={cal.mean_gap} label={cal.bias_label[0].toUpperCase() + cal.bias_label.slice(1)} />
                    <p className="mt-3 text-xs text-muted-foreground">
                      {cal.bias_label === "calibrated"
                        ? "The average confidence gap lies within ±0.10."
                        : cal.bias_label === "overconfident"
                        ? "Forecasts exceed observed results by more than 0.10 on average."
                        : "Forecasts fall below observed results by more than 0.10 on average."}
                    </p>
                  </CardContent>
                </Card>

                {reversedPoints.length >= 3 && (
                  <Card>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-base">
                        <TrendingUp className="h-4 w-4" />
                        Rolling 5-point average gap
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <CalibrationSeries average points={reversedPoints} />
                      <p className="mt-2 text-xs text-muted-foreground">
                        Each point averages the last five outcomes. Follow the line to see sustained changes in calibration.
                      </p>
                    </CardContent>
                  </Card>
                )}

                <OutcomeHistory points={reversedPoints} />
              </>
            )}
          </>
        )}
      </div>
      <PublicSiteFooter paper />
    </div>
  );
}
