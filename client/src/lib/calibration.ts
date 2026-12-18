import { useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { saveBlob } from "./download";
import type { CalibrationPoint } from "@/components/pv/calibration-series";

type Bias = "calibrated" | "underconfident" | "overconfident";
type Trend = { direction: "stable" | "improving" | "worsening"; delta: number } &
  Record<"recent_mean_gap" | "previous_mean_gap", number>;

export type CalibrationData = {
  wallet_address: string;
  agent_name: string | null;
  agent_id: string;
  outcome_count: number;
  time_series: CalibrationPoint[];
  has_private_outcomes?: boolean;
  pending_outcome_count?: number;
  calibration_trend: Trend | null;
  calibration: ({
    bias_label: Bias; thresholds?: Record<Bias, string>; interpretation?: Record<Bias, string>;
  } & Record<"mean_gap" | "variance", number>) | null;
};

export function useCalibrationExport(wallet: string) {
  const { toast } = useToast();
  const [downloading, setDownloading] = useState(false);
  async function downloadCsv() {
    if (downloading) return;
    setDownloading(true);
    try {
      const response = await fetch(`/v1/calibration/${encodeURIComponent(wallet)}/export.csv`, { credentials: "include" });
      if (!response.ok) {
        const auth = response.status === 401;
        toast({ title: auth ? "Authentication required" : "Export failed", variant: "destructive",
          description: auth ? "Sign in as the owner or include the owner API key as a Bearer token to export all outcomes." : "Could not download calibration data." });
        return;
      }
      saveBlob(await response.blob(), `calibration-${wallet.slice(0, 12)}.csv`);
    } catch {
      toast({ title: "Export failed", description: "Could not reach the service. Retry the request.", variant: "destructive" });
    } finally { setDownloading(false); }
  }
  return { downloading, downloadCsv };
}
