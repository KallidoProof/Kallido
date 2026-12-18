import { CalibrationTrend, BiasMeter } from "./calibration-summary";
import { useCalibrationExport, type CalibrationData } from "@/lib/calibration";
import { CalibrationSeries } from "@/components/pv/calibration-series";
import { requestErrorMessage } from "@/lib/api-error";
import { Link } from "wouter";
import { buildRecordOptionLabel } from "@/lib/record-label";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Target, ChevronDown, ChevronUp, Download, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { useState } from "react";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { WalletLoginModal } from "@/components/wallet-login-modal";

const BIAS_STYLES = {
  calibrated:    { badge: "ledger-tag ledger-tag--calibrated", label: "Calibrated" },
  overconfident: { badge: "ledger-tag ledger-tag--overconfident", label: "Overconfident" },
  underconfident:{ badge: "ledger-tag ledger-tag--underconfident", label: "Underconfident" },
};

function OutcomeScore({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <label className="grid gap-1 text-xs">Outcome score (0.00 – 1.00)
    <input className="rounded-md border bg-background px-3 py-2" value={value} type="number" step="0.01"
      min="0" max="1" placeholder="0.75" onChange={event => onChange(event.target.value)} />
  </label>;
}

export function CalibrationCard({ data, wallet }: { data: CalibrationData; wallet: string }) {
  const [expanded, setExpanded] = useState(false);
  const { downloading, downloadCsv } = useCalibrationExport(data.wallet_address);
  const [loginModalOpen, setLoginModalOpen] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [recordId, setRecordId] = useState("");
  const [outcomeScore, setOutcomeScore] = useState("");
  const { toast } = useToast();
  const { isAuthenticated, walletAddress } = useWalletAuth();
  const isOwner = isAuthenticated && !!walletAddress && walletAddress === wallet;

  const { data: eligibleData, isLoading: eligibleLoading } = useQuery<{
    records: { id: string; name: string | null; confidence_level: number; created_at: string }[];
  }>({
    queryKey: ["/v1/calibration", wallet, "eligible-records"],
    queryFn: () =>
      fetch(`/v1/calibration/${wallet}/eligible`, { credentials: "include" }).then((r) => {
        if (!r.ok) throw new Error("Could not fetch eligible records");
        return r.json();
      }),
    enabled: isOwner && showForm,
    staleTime: 30_000,
  });
  const eligibleRecords = eligibleData?.records ?? [];

  const submitOutcomeMutation = useMutation({
    mutationFn: (body: { record_id: string; outcome_score: number; visibility: string }) =>
      apiRequest("POST", "/v1/outcomes", body),
    onSuccess: () => {
      toast({ title: "Outcome recorded", description: "Calibration data updated." });
      setRecordId("");
      setOutcomeScore("");
      setShowForm(false);
      queryClient.invalidateQueries({ queryKey: ["/v1/calibration", wallet] });
      queryClient.invalidateQueries({ queryKey: ["/v1/calibration", wallet, "eligible-records"] });
    },
    onError: (err: any) => {
      const description = requestErrorMessage(err, "Failed to submit outcome.");
      toast({ title: "Submission failed", description, variant: "destructive" });
    },
  });

  function handleOutcomeSubmit(e: React.FormEvent) {
    e.preventDefault();
    const score = parseFloat(outcomeScore);
    if (!recordId) {
      toast({ title: "Choose a record first", variant: "destructive" });
      return;
    }
    if (isNaN(score) || score < 0 || score > 1) {
      toast({ title: "Enter a score from 0 to 1.", variant: "destructive" });
      return;
    }
    submitOutcomeMutation.mutate({ record_id: recordId, outcome_score: score, visibility: "public" });
  }

  const pendingCount = data.pending_outcome_count ?? 0;

  const outcomeForm = (
    <form onSubmit={handleOutcomeSubmit} className="space-y-3">
      {data.calibration && <p className="text-xs font-medium">Record a new outcome</p>}
      <div className="space-y-1">
        <label htmlFor="outcome-record" className="text-xs font-medium text-muted-foreground">Record</label>
        {eligibleLoading ? (
          <p className="text-xs text-muted-foreground py-1">Loading eligible records…</p>
        ) : eligibleRecords.length === 0 ? (
          <p className="text-xs text-muted-foreground py-1" data-testid="text-no-eligible-records">
            Submit a record with <code className="text-xs">metadata.confidence_level</code> first.
          </p>
        ) : (
          <select id="outcome-record"
            value={recordId}
            onChange={(e) => setRecordId(e.target.value)}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
            data-testid="select-record-id"
          >
            <option value="">Choose a record…</option>
            {eligibleRecords.map((p) => (
              <option key={p.id} value={p.id}>
                {buildRecordOptionLabel(p)}
              </option>
            ))}
          </select>
        )}
      </div>
      {eligibleRecords.length > 0 && <OutcomeScore value={outcomeScore} onChange={setOutcomeScore} />}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={submitOutcomeMutation.isPending || eligibleRecords.length === 0}>
          {submitOutcomeMutation.isPending ? "Submitting…" : "Submit outcome"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setShowForm(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );

  if (!data.calibration || data.outcome_count === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            <Target className="h-4 w-4" />
            Confidence calibration
            {isOwner && (
              <span className="ml-auto flex items-center gap-2">
                {pendingCount > 0 && (
                  <span
                    className="ledger-tag ledger-tag--pending"
                    data-testid="cal-awaiting-outcome"
                  >
                    {pendingCount} record{pendingCount !== 1 ? "s" : ""} awaiting an outcome
                  </span>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-xs"
                  onClick={() => setShowForm((v) => !v)}
                >
                  <Plus className="h-3.5 w-3.5 mr-1" />
                  Add outcome
                </Button>
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isOwner && showForm ? (
            outcomeForm
          ) : (
            <div className="flex flex-col items-center gap-2 py-6 text-center">
              <Target className="h-8 w-8 text-muted-foreground/30" />
              <p className="text-sm font-medium text-muted-foreground">No outcome data yet</p>
              <p className="text-xs text-muted-foreground max-w-sm">
                Report an outcome for a forecast to see calibration metrics.
              </p>
              <Button asChild variant="outline" size="sm" className="mt-2">
                <a href={`/agent/${wallet}/calibration`}>View calibration dashboard</a>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }


  const { mean_gap, variance, bias_label } = data.calibration;
  const style = BIAS_STYLES[bias_label] ?? BIAS_STYLES.calibrated;
  const hasChart = data.time_series.length >= 2;
  const showChart = expanded;
  const trend = data.calibration_trend ?? null;

  const loginForExport = !isAuthenticated && !!data.has_private_outcomes;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Target className="h-4 w-4" />
          Confidence calibration
          <span
            className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${style.badge}`}
            data-testid="cal-bias"
          >
            {style.label}
          </span>
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="text-xs px-1.5 h-auto py-0.5 font-normal text-muted-foreground"
          >
            <Link href={`/rankings?calibration=${bias_label}`}>
              See all {style.label.toLowerCase()} agents
            </Link>
          </Button>
          <span className="ml-auto flex items-center gap-2">
            {isOwner && pendingCount > 0 && (
              <span
                className="ledger-tag ledger-tag--pending"
                data-testid="cal-awaiting-outcome"
              >
                {pendingCount} record{pendingCount !== 1 ? "s" : ""} awaiting an outcome
              </span>
            )}
            <span className="text-xs font-normal text-muted-foreground">
              {data.outcome_count} outcome{data.outcome_count !== 1 ? "s" : ""}
            </span>
            {isOwner && (
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setShowForm((v) => !v)}
                aria-label="Add an outcome"
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              asChild
              size="sm"
              variant="ghost"
            >
              <Link href={`/agent/${wallet}/calibration`} className="text-xs">
                Full dashboard
              </Link>
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => loginForExport ? setLoginModalOpen(true) : void downloadCsv()}
                  disabled={downloading}
                  aria-label={loginForExport ? "Log in to download full history" : "Download calibration history as CSV"}
                >
                  <Download className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              {loginForExport && (
                <TooltipContent>
                  Log in to download full history
                </TooltipContent>
              )}
            </Tooltip>
            {hasChart && (
              <Button
                size="icon"
                variant="ghost"
                onClick={() => setExpanded((v) => !v)}
                aria-label={expanded ? "Collapse chart" : "Expand chart"}
              >
                {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </Button>
            )}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-md bg-muted/30 p-3 text-center">
            <p
              className={`text-xl font-bold tabular-nums ${mean_gap > 0.10 ? "text-[hsl(var(--status-pending))]" : mean_gap < -0.10 ? "text-[var(--pv-accent)]" : "text-[hsl(var(--status-verified))]"}`}
              data-testid="cal-average-gap"
            >
              {mean_gap > 0 ? "+" : ""}{mean_gap.toFixed(3)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Mean gap</p>
          </div>
          <div className="rounded-md bg-muted/30 p-3 text-center">
            <p className="text-xl font-bold tabular-nums">
              {variance.toFixed(4)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Variance</p>
          </div>
          <div className="rounded-md bg-muted/30 p-3 text-center">
            <p className="text-xl font-bold tabular-nums">
              {data.outcome_count}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Data points</p>
          </div>
        </div>

        <CalibrationTrend trend={trend} />
        <BiasMeter value={mean_gap} label={style.label} />
        <p className="text-xs text-muted-foreground">
          {bias_label === "calibrated"
            ? "Average confidence is within ±0.10 of outcomes."
            : bias_label === "overconfident"
            ? "Forecasts exceed outcomes by more than 0.10 on average."
            : "Forecasts fall short of outcomes by more than 0.10 on average."}
        </p>

        {showChart && hasChart && (
          <CalibrationSeries compact points={[...data.time_series].reverse()} />
        )}

        {isOwner && showForm && (
          outcomeForm
        )}
      </CardContent>
      <WalletLoginModal open={loginModalOpen} onOpenChange={setLoginModalOpen} redirectTo={`/agent/${data.wallet_address}`} />
    </Card>
  );
}
