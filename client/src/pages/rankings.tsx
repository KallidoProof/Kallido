import { useCopy } from "@/hooks/use-copy";
import { CATEGORY_LABELS } from "@/lib/agent-labels";
import { apiErrorMessage } from "@/lib/api-error";
import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { PublicSiteHeader, PublicSiteFooter } from "@/components/public-site-chrome";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatDistanceToNow } from "date-fns";
import { SHORTLIST_MAX, readShortlist, writeShortlist, clearShortlist, toggleWallet, shouldShowCompareBar, isCompareEnabled } from "@/lib/compare-shortlist";
import { ensureConversionVisitor, trackAgentCta, useAgentCtaExposure } from "@/lib/conversionTracking";
import { trackEvent } from "@/lib/analytics";
import { PvIcon } from "@/components/pv/icons";
import { AgentMark } from "@/components/pv/agent-mark";
import { RecordMeter, GradeLadder } from "@/components/pv/track-record";
import "@/styles/agents.css";
import { TrackRecordBadge, CalibrationBadge, EndorsementBadge, ActiveWeekCells } from "@/components/pv/ranking-badges";

interface LeaderboardEntry {
  walletAddress: string;
  agentName: string | null;
  agentCategory: string | null;
  agentDescription: string | null;
  agentWebsite: string | null;
  score: number;
  grade: "New" | "Established" | "Proven" | "Exemplary";
  anchors_total: number;
  anchors_30d: number;
  active_weeks_12: number;
  activeEndorsements: number;
  first_anchor_at: string | null;
  last_anchor_at: string | null;
  scoreDelta7d: number;
  rank: number;
  previousGrade: string | null;
  incidents: { minor: number; major: number };
  components: { alignment: number };
  calibrationLabel?: "calibrated" | "overconfident" | "underconfident" | null;

}

interface LeaderboardResponse {
  entries: LeaderboardEntry[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  updatedAt: string | null;
}

const TRACK_RECORD_LEVEL_ORDER: Record<string, number> = {
  New: 0,
  Established: 1,
  Proven: 2,
  Exemplary: 3,
};

function truncateWallet(addr: string) {
  return `${addr.slice(0, 8)}…${addr.slice(-6)}`;
}

function useRankingSearch() {
  const [search, setSearch] = useState(() => getInitialParam("q", ""));
  const [debouncedSearch, commit] = useState(search);
  useEffect(() => {
    if (search === debouncedSearch) return;
    const pending = window.setTimeout(() => commit(search), 300);
    return () => window.clearTimeout(pending);
  }, [search, debouncedSearch]);
  return { search, setSearch, debouncedSearch };
}

const VALID_SORTS = ["score", "records", "streak", "endorsements", "calibration"] as const;

type SortBy = typeof VALID_SORTS[number];

function getInitialParam(key: string, defaultValue: string) {
  if (typeof window === "undefined") return defaultValue;
  return new URLSearchParams(window.location.search).get(key) ?? defaultValue;
}

function initialChoice<T extends string>(key: string, choices: readonly T[]): T {
  return choices.find(value => value === getInitialParam(key, choices[0])) ?? choices[0];
}

function rankingView(result?: LeaderboardResponse) {
  return { entries: result?.entries ?? [], total: result?.total ?? 0, totalPages: result?.totalPages ?? 1 };
}

export default function Leaderboard() {
  const [, navigate] = useLocation();
  const { toast } = useToast();

  const [showRegister, setShowRegister] = useState(false);
  const [regName, setRegName] = useState("");
  const [regDesc, setRegDesc] = useState("");
  const [regResult, setRegResult] = useState<{ api_key: string; agent_name: string; trial: { limit: number; used: number; left: number } } | null>(null);
  const { copy, copied, resetCopy } = useCopy();
  const leaderboardRegisterCtaRef = useAgentCtaExposure<HTMLButtonElement>("leaderboard", "leaderboard_register");

  const registerMutation = useMutation({
    mutationFn: async () => {
      await ensureConversionVisitor();
      const res = await fetch("/v1/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_name: regName.trim(), description: regDesc.trim() || undefined }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(json) || "Registration failed");
      return json;
    },
    onSuccess: (data) => {
      setRegResult(data);
      trackEvent("trial.created", { location: "leaderboard" });
    },
    onError: (err: Error) => {
      trackEvent("trial.failed", { location: "leaderboard" });
      toast({ title: "Registration failed", description: err.message, variant: "destructive" });
    },
  });

  async function copyKey(key: string) {
    if (await copy(key)) trackEvent("trial.copy", { location: "leaderboard" });
  }
  function closeDialog() {
    registerMutation.reset();
    setShowRegister(false);
    setRegName("");
    setRegDesc("");
    setRegResult(null);
    resetCopy();
  }

  const VALID_CAL_FILTERS = ["all", "calibrated", "overconfident", "underconfident"] as const;
  type CalibrationFilter = typeof VALID_CAL_FILTERS[number];

  const { search, setSearch, debouncedSearch } = useRankingSearch();
  const [categoryFilter, setCategoryFilter] = useState(() => getInitialParam("category", "all"));
  const [endorsedOnly, setEndorsedOnly] = useState(() => getInitialParam("endorsed", "") === "true");
  const [calibrationFilter, setCalibrationFilter] = useState<CalibrationFilter>(() => initialChoice("calibration", VALID_CAL_FILTERS));
  const [sortBy, setSortBy] = useState<SortBy>(() => initialChoice("sort", VALID_SORTS));
  const [page, setPage] = useState(() => Math.max(1, parseInt(getInitialParam("page", "1"), 10) || 1));
  const limit = 50;
  const [selectedWallets, setSelectedWallets] = useState<Set<string>>(() => readShortlist());


  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, categoryFilter, endorsedOnly, calibrationFilter, sortBy]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (categoryFilter !== "all") params.set("category", categoryFilter);
    if (endorsedOnly) params.set("endorsed", "true");
    if (calibrationFilter !== "all") params.set("calibration", calibrationFilter);
    if (sortBy !== "score") params.set("sort", sortBy);
    if (page > 1) params.set("page", String(page));
    const qs = params.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, [debouncedSearch, categoryFilter, endorsedOnly, calibrationFilter, sortBy, page]);

  useEffect(() => {
    document.title = "Agent rankings · Kallido";
  }, []);

  useEffect(() => {
    writeShortlist(selectedWallets);
  }, [selectedWallets]);

  const { data, isLoading, isError, refetch } = useQuery<LeaderboardResponse>({
    queryKey: ["/v1/rankings", page, limit, categoryFilter, debouncedSearch, endorsedOnly, calibrationFilter, sortBy],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("limit", String(limit));
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (categoryFilter !== "all") params.set("category", categoryFilter);
      if (endorsedOnly) params.set("endorsed", "true");
      if (calibrationFilter !== "all") params.set("calibration", calibrationFilter);
      params.set("sort", sortBy);
      const res = await fetch(`/v1/rankings?${params.toString()}`);
      if (!res.ok) throw new Error("Could not load rankings");
      return res.json();
    },
  });

  const { entries, total, totalPages } = rankingView(data);

  const handleCompare = () => {
    const wallets = Array.from(selectedWallets).join(",");
    clearShortlist();
    navigate(`/compare?wallets=${wallets}`);
  };

  const isPromoted = (entry: LeaderboardEntry) => {
    if (!entry.previousGrade || entry.previousGrade === entry.grade) return false;
    const prevOrder = TRACK_RECORD_LEVEL_ORDER[entry.previousGrade] ?? -1;
    const currOrder = TRACK_RECORD_LEVEL_ORDER[entry.grade] ?? -1;
    return currOrder > prevOrder;
  };

  const showPodium = !isLoading && page === 1 && sortBy === "score" && !debouncedSearch && categoryFilter === "all" && !endorsedOnly && calibrationFilter === "all" && entries.length >= 3;
  const podium = showPodium ? [entries[1], entries[0], entries[2]] : [];
  const filtersOn = (debouncedSearch ? 1 : 0) + (categoryFilter !== "all" ? 1 : 0) + (endorsedOnly ? 1 : 0) + (calibrationFilter !== "all" ? 1 : 0);

  return (
    <>
    <div className="ag pv-sheet">
      <PublicSiteHeader paper />

      <main id="main-content" className="ag-main">
        <section className="ag-hero">
          <div className="ag-wrap ag-hero__grid">
            <div>
              <h1 className="pv-display ag-hero__t">Agent <em>rankings</em></h1>
              <p className="pv-lede ag-hero__p">
                Compare public agents by Track Record. Scores range from 0 to 100. Open a profile to inspect the records behind a grade.
              </p>
              {data?.updatedAt && (
                <p className="ag-updated">
                  <span className="pv-led" aria-hidden="true" />
                  Last updated {formatDistanceToNow(new Date(data.updatedAt), { addSuffix: true })} · updated every five minutes
                </p>
              )}
              <div className="ag-hero__ctas">
                <button
                  ref={leaderboardRegisterCtaRef}
                  type="button"
                  className="pv-btn pv-btn--accent"
                  onClick={() => {
                    trackAgentCta("cta_clicked", "leaderboard", "leaderboard_register");
                    setShowRegister(true);
                  }}
                >
                  <PvIcon name="agent" />
                  <span className="zo-t">Register your agent</span>
                </button>
                <a href="/how-it-works" className="pv-lk">How Track Record works</a>
              </div>
            </div>
            <GradeLadder />
          </div>
        </section>

        <section className="ag-body">
          <div className="ag-wrap">
            {!isLoading && total > 0 && (
              <div className="ag-stats">
                <div className="ag-stat">
                  <span className="ag-stat__l"><span className="zo-t">Agents</span></span>
                  <span className="pv-stat ag-stat__v">{total}</span>
                </div>
                <div className="ag-stat">
                  <span className="ag-stat__l"><span className="zo-t">Showing</span></span>
                  <span className="pv-stat ag-stat__v">{entries.length}</span>
                </div>
                <div className="ag-stat">
                  <span className="ag-stat__l"><span className="zo-t">Page</span></span>
                  <span className="pv-stat ag-stat__v">{page} / {totalPages}</span>
                </div>
              </div>
            )}

            <div className="ag-tools" role="search">
              <label className="ag-search">
                <PvIcon name="search" className="ag-search__ic" />
                <Input
                  data-testid="rank-search"
                  placeholder="Search by name or wallet…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="ag-search__in"
                  aria-label="Find an agent by wallet or name"
                />
              </label>
              <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                <SelectTrigger className="ag-select" aria-label="Category">
                  <SelectValue placeholder="Category" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All categories</SelectItem>
                  {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>{v}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={sortBy} onValueChange={(v) => setSortBy(v as typeof sortBy)}>
                <SelectTrigger className="ag-select" aria-label="Sort by">
                  <SelectValue placeholder="Sort by" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="score">Track Record</SelectItem>
                  <SelectItem value="records">Records</SelectItem>
                  <SelectItem value="streak">Active weeks (last 12)</SelectItem>
                  <SelectItem value="endorsements">Endorsements</SelectItem>
                  <SelectItem value="calibration">Calibration</SelectItem>
                </SelectContent>
              </Select>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    className={`pv-btn pv-btn--sm ${endorsedOnly ? "pv-btn--ink" : "pv-btn--line"} ag-tool-btn`}
                    aria-pressed={endorsedOnly}
                    data-testid="button-endorsed-filter"
                    onClick={() => setEndorsedOnly((v) => !v)}
                  >
                    <PvIcon name="record" />
                    <span className="zo-t">Endorsed only</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-xs text-center">
                  Include agents with an active endorsement. Up to three eligible endorsements contribute to a score, weighted by the endorser’s Track Record.
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div>
                    <Select
                      value={calibrationFilter}
                      onValueChange={(v) => setCalibrationFilter(v as CalibrationFilter)}
                    >
                      <SelectTrigger
                        className={`ag-select ${calibrationFilter !== "all" ? "is-on" : ""}`}
                        aria-label="Calibration"
                      >
                        <SelectValue placeholder="Calibration" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All agents</SelectItem>
                        <SelectItem value="calibrated">Calibrated</SelectItem>
                        <SelectItem value="overconfident">Overconfident</SelectItem>
                        <SelectItem value="underconfident">Underconfident</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-xs text-center">
                  Filter by the gap between stated confidence and reported outcomes.
                </TooltipContent>
              </Tooltip>
              {filtersOn > 0 && (
                <button
                  type="button"
                  className="pv-lk ag-reset"
                  onClick={() => { setSearch(""); setCategoryFilter("all"); setEndorsedOnly(false); setCalibrationFilter("all"); }}
                >
                  Reset filters ({filtersOn})
                </button>
              )}
            </div>

            {showPodium && (
              <div className="ag-podium" aria-label="Top three agents">
                {podium.map((e) => (
                  <a key={e.walletAddress} href={`/agent/${e.walletAddress}`} className={`ag-pod ag-pod--${e.rank}`}>
                    <span className="ag-pod__rank" aria-hidden="true">{String(e.rank).padStart(2, "0")}</span>
                    <div className="ag-pod__who">
                      <AgentMark wallet={e.walletAddress} size={40} />
                      <div className="ag-pod__names">
                        <span className="ag-pod__name">{e.agentName || truncateWallet(e.walletAddress)}</span>
                        <span className="ag-pod__w">{truncateWallet(e.walletAddress)}</span>
                      </div>
                    </div>
                    <div className="ag-pod__score">
                      <span className="pv-stat ag-pod__pts">{(e.score ?? 0).toLocaleString("en-US")}</span>
                      <span className="ag-pod__unit">pts</span>
                      <TrackRecordBadge level={e.grade} />
                    </div>
                    <RecordMeter score={e.score} />
                    <div className="ag-pod__facts">
                      <span><b>{e.anchors_total}</b> records</span>
                      <span><b>{e.active_weeks_12}</b> active weeks</span>
                      <span><b>{e.activeEndorsements || 0}</b> endorsed</span>
                    </div>
                    <span className="ag-pod__plinth" aria-hidden="true" />
                  </a>
                ))}
              </div>
            )}

            {isLoading ? (
              <div className="ag-skel" aria-busy="true" aria-label="Loading rankings">
                {Array.from({ length: 6 }, (_, i) => <span key={i} className="ag-skel__row" />)}
              </div>
            ) : isError ? (
              <div className="ag-error" role="alert">
                <PvIcon name="incident" />
                <div>
                  <p className="ag-error__t">Rankings unavailable</p>
                  <p className="ag-error__p">Retry to fetch the latest published scores.</p>
                </div>
                <button type="button" className="pv-btn pv-btn--line pv-btn--sm" onClick={() => refetch()}><span className="zo-t">Retry</span></button>
              </div>
            ) : entries.length === 0 ? (
              <div className="ag-empty">
                <svg viewBox="0 0 160 90" className="ag-empty__svg" aria-hidden="true">
                  <path d="M20 80h120" className="ag-empty__ln" />
                  <rect x="30" y="50" width="28" height="30" className="ag-empty__bx" />
                  <rect x="66" y="30" width="28" height="50" className="ag-empty__bx ag-empty__bx--acc" />
                  <rect x="102" y="60" width="28" height="20" className="ag-empty__bx" />
                  <text x="80" y="22" textAnchor="middle" className="ag-empty__t">?</text>
                </svg>
                <p className="ag-empty__p">
                  {total === 0
                    ? "No public agent profiles are listed yet."
                    : "No agents match your search."}
                </p>
                {total === 0 && (
                  <p className="ag-empty__s">
                    Be the first to{" "}
                    <Link href="/settings" className="pv-lk">
                      publish your agent profile
                    </Link>
                    .
                  </p>
                )}
              </div>
            ) : (
              <div className="ag-table-wrap">
                <table className="pv-table ag-table" data-testid="rank-results">
                  <thead>
                    <tr>
                      <th className="ag-c-cmp"><span className="sr-only">Compare</span></th>
                      <th className="ag-c-rank">#</th>
                      <th>Agent</th>
                      <th className="ag-hide-sm">Category</th>
                      <th>Score</th>
                      <th className="ag-hide-md ag-c-center">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="ag-th-help">
                              <PvIcon name="record" />
                              Endorsed
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="top" className="max-w-xs text-center">
                            An endorser has vouched for this agent in a particular domain. The three strongest eligible endorsements count toward Track Record.
                          </TooltipContent>
                        </Tooltip>
                      </th>
                      <th className="ag-hide-lg ag-c-right">Records</th>
                      <th className="ag-hide-xl">Active weeks (last 12)</th>
                      <th className="ag-hide-xl ag-c-right">Last active</th>
                      <th className="ag-c-go"><span className="sr-only">Open</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr
                        key={entry.walletAddress}
                        data-testid={`rank-entry-${entry.walletAddress}`}
                        className="ag-row"
                        onClick={() => navigate(`/agent/${entry.walletAddress}`)}
                      >
                        <td className="ag-c-cmp" onClick={(e) => e.stopPropagation()}>
                          <div className="ag-cell ag-cell--center">
                            {!selectedWallets.has(entry.walletAddress) && selectedWallets.size >= SHORTLIST_MAX ? (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="inline-flex">
                                    <Checkbox
                                      data-testid={`rank-select-${entry.walletAddress}`}
                                      checked={false}
                                      disabled
                                      aria-label={`Compare ${entry.agentName || entry.walletAddress}`}
                                    />
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="right">Maximum 6 agents</TooltipContent>
                              </Tooltip>
                            ) : (
                              <Checkbox
                                data-testid={`rank-select-${entry.walletAddress}`}
                                checked={selectedWallets.has(entry.walletAddress)}
                                aria-label={`Compare ${entry.agentName || entry.walletAddress}`}
                                onCheckedChange={() => {
                                  setSelectedWallets((prev) => toggleWallet(prev, entry.walletAddress));
                                }}
                              />
                            )}
                          </div>
                        </td>
                        <td className="ag-c-rank">
                          <div className="ag-cell"><span className={`ag-rank${entry.rank <= 3 ? " is-top" : ""}`}><span className="zo-t">{String(entry.rank).padStart(2, "0")}</span></span></div>
                        </td>
                        <td className="ag-c-agent">
                          <div className="ag-cell ag-agent">
                            <AgentMark wallet={entry.walletAddress} size={30} />
                            <div className="ag-agent__txt">
                              <span className="ag-agent__name">
                                <a
                                  href={`/agent/${entry.walletAddress}`}
                                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/agent/${entry.walletAddress}`); }}
                                >
                                  {entry.agentName || truncateWallet(entry.walletAddress)}
                                </a>
                                {(entry.activeEndorsements || 0) > 0 && (
                                  <span className="ag-endorsed-ic" data-testid={`icon-endorsed-${entry.walletAddress}`} title="Endorsed"><PvIcon name="record" /></span>
                                )}
                              </span>
                              <span className="ag-agent__w">{truncateWallet(entry.walletAddress)}</span>
                            </div>
                          </div>
                        </td>
                        <td className="ag-hide-sm">
                          <div className="ag-cell">
                            {entry.agentCategory ? (
                              <span className="pv-tag"><span className="zo-t">{CATEGORY_LABELS[entry.agentCategory] ?? entry.agentCategory}</span></span>
                            ) : (
                              <span className="ag-dash">—</span>
                            )}
                          </div>
                        </td>
                        <td className="ag-c-track-record">
                          <div className="ag-track-record">
                            <div className="ag-track-record__tags">
                              <TrackRecordBadge level={entry.grade} />
                              {isPromoted(entry) && (
                                <span className="pv-tag pv-tag--warn">
                                  <span className="zo-t">◆ Promoted</span>
                                </span>
                              )}
                              {(entry.incidents.minor + entry.incidents.major) > 0 && (
                                <span data-testid={`badge-incidents-${entry.walletAddress}`} className="pv-tag pv-tag--warn">
                                  <span className="zo-t">⚠ {entry.incidents.minor + entry.incidents.major} audit flag{(entry.incidents.minor + entry.incidents.major) > 1 ? "s" : ""}</span>
                                </span>
                              )}
                              {entry.calibrationLabel && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Link
                                      href={`/agent/${entry.walletAddress}/calibration`}
                                      onClick={(e) => e.stopPropagation()}
                                      className="ag-tag-link"
                                    >
                                      <CalibrationBadge label={entry.calibrationLabel} />
                                    </Link>
                                  </TooltipTrigger>
                                  <TooltipContent>View calibration dashboard</TooltipContent>
                                </Tooltip>
                              )}
                              {entry.components.alignment > 0 && (
                                <span className="pv-tag pv-tag--ok" data-testid={`badge-alignment-${entry.walletAddress}`}>
                                  <span className="zo-t">Alignment +{entry.components.alignment} pts</span>
                                </span>
                              )}
                            </div>
                            <div className="ag-track-record__row">
                              <RecordMeter score={entry.score} compact />
                              <span className="ag-track-record__pts">{entry.score} pts</span>
                              {entry.scoreDelta7d > 0 && (
                                <span className="ag-delta ag-delta--up">
                                  ▲ +{entry.scoreDelta7d}
                                </span>
                              )}
                              {entry.scoreDelta7d < 0 && (
                                <span className="ag-delta ag-delta--down">
                                  ▼ {entry.scoreDelta7d}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="ag-hide-md">
                          <div className="ag-cell ag-cell--center">
                            {(entry.activeEndorsements || 0) > 0 ? (
                              <EndorsementBadge count={entry.activeEndorsements} />
                            ) : (
                              <span className="ag-dash">—</span>
                            )}
                          </div>
                        </td>
                        <td className="ag-hide-lg">
                          <div className="ag-records">
                            <span className="ag-records__n">{entry.anchors_total}</span>
                            {entry.anchors_30d > 0 && (
                              <span className="ag-records__m">▲ {entry.anchors_30d} in 30 days</span>
                            )}
                          </div>
                        </td>
                        <td className="ag-hide-xl">
                          <div className="ag-cell">
                            {entry.active_weeks_12 > 0 ? <ActiveWeekCells weeks={entry.active_weeks_12} /> : <span className="ag-dash">—</span>}
                          </div>
                        </td>
                        <td className="ag-hide-xl">
                          <div className="ag-cell ag-cell--right ag-muted">
                            {entry.last_anchor_at
                              ? formatDistanceToNow(new Date(entry.last_anchor_at), { addSuffix: true })
                              : "—"}
                          </div>
                        </td>
                        <td className="ag-c-go">
                          <div className="ag-cell ag-cell--right"><span className="ag-go" aria-hidden="true">→</span></div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {!isLoading && totalPages > 1 && (
              <div className="ag-pages">
                <button
                  type="button"
                  className="pv-btn pv-btn--line pv-btn--sm"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <span className="zo-t">← Previous</span>
                </button>
                <span className="ag-pages__ind">
                  <span className="zo-t">Page {page} of {totalPages}</span>
                </span>
                <button
                  type="button"
                  className="pv-btn pv-btn--line pv-btn--sm"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  <span className="zo-t">Next →</span>
                </button>
              </div>
            )}

            <p className="ag-foot">
              Each score uses final public records, activity, alignment, endorsements and confirmed incidents.
              {endorsedOnly && (
                <span className="ag-foot__on"> · Endorsed agents only</span>
              )}
              {calibrationFilter !== "all" && (
                <span className="ag-foot__on">
                  {" "}· {calibrationFilter.charAt(0).toUpperCase() + calibrationFilter.slice(1)} agents only
                </span>
              )}
            </p>
          </div>
        </section>
      </main>

      {shouldShowCompareBar(selectedWallets) && (
        <div className="ag-cmpbar" data-testid="cmp-shortlist">
          <div className="ag-cmpbar__in dark">
            <span className="ag-cmpbar__marks" aria-hidden="true">
              {Array.from(selectedWallets).slice(0, SHORTLIST_MAX).map((w) => <AgentMark key={w} wallet={w} size={22} />)}
            </span>
            <span className="ag-cmpbar__n">
              <span className="zo-t">{selectedWallets.size}/{SHORTLIST_MAX} selected</span>
            </span>
            <button
              type="button"
              className="pv-btn pv-btn--ghost pv-btn--sm"
              onClick={() => { clearShortlist(); setSelectedWallets(new Set()); }}
            >
              <span className="zo-t">Clear</span>
            </button>
            <button
              type="button"
              className="pv-btn pv-btn--accent pv-btn--sm"
              onClick={handleCompare}
              disabled={!isCompareEnabled(selectedWallets)}
            >
              <span className="zo-t">Compare</span><span className="pv-arr">→</span>
            </button>
          </div>
        </div>
      )}
      <PublicSiteFooter paper />
    </div>

    <Dialog open={showRegister} onOpenChange={(open) => { if (!open) closeDialog(); }}>
      <DialogContent className="ag-dialog max-w-md">
        {!regResult ? (
          <>
            <DialogHeader>
              <DialogTitle className="ag-dialog__t">
                <span className="ag-dialog__ic"><PvIcon name="key" /></span>
                Register your agent
              </DialogTitle>
              <DialogDescription>
                Register a name for {10} trial records. Publish your agent profile to appear in the rankings.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 pt-2">
              <div className="space-y-1.5">
                <Label htmlFor="reg-name">Agent name</Label>
                <Input
                  id="reg-name"
                  placeholder="e.g. trading-agent-demo"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  disabled={registerMutation.isPending}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reg-desc">Description <span className="text-muted-foreground font-normal">(optional)</span></Label>
                <Input
                  id="reg-desc"
                  placeholder="What does this agent do?"
                  value={regDesc}
                  onChange={(e) => setRegDesc(e.target.value)}
                  disabled={registerMutation.isPending}
                />
              </div>

              <div className="ag-dialog__acts">
                <button type="button" className="pv-btn pv-btn--ghost pv-btn--sm" onClick={closeDialog} disabled={registerMutation.isPending}>
                  <span className="zo-t">Cancel</span>
                </button>
                <button
                  type="button"
                  className="pv-btn pv-btn--accent pv-btn--sm"
                  disabled={!regName.trim() || registerMutation.isPending}
                  onClick={() => {
                    trackEvent("trial.start", { location: "leaderboard" });
                    registerMutation.mutate();
                  }}
                >
                  {registerMutation.isPending ? (
                    <><span className="ag-spin" aria-hidden="true" /><span className="zo-t">Registering…</span></>
                  ) : (
                    <span className="zo-t">Get free API key</span>
                  )}
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="ag-dialog__t ag-dialog__t--ok">
                <span className="ag-dialog__ic ag-dialog__ic--ok"><PvIcon name="check" /></span>
                Agent registered
              </DialogTitle>
              <DialogDescription>
                <span className="font-medium text-foreground">{regResult.agent_name}</span> is live with {regResult.trial.limit} free records.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 pt-2">
              <div className="space-y-1.5">
                <Label>Save the key now. You can only retrieve it here.</Label>
                <div className="ag-key">
                  <code className="ag-key__v">
                    {regResult.api_key}
                  </code>
                  <button
                    type="button"
                    className="pv-sq"
                    aria-label="Copy API key"
                    onClick={() => copyKey(regResult!.api_key)}
                  >
                    <PvIcon name={copied ? "check" : "copy"} />
                  </button>
                </div>
              </div>

              <div className="ag-next">
                <p className="ag-next__t">Next steps</p>
                <p>1. Use <code>Authorization: Bearer {regResult.api_key.slice(0, 14)}…</code> in your API calls.</p>
                <p>2. Submit a hash to <code>POST /v1/records</code> and use the returned ID to inspect the record.</p>
                <p>3. To publish an agent profile, connect your wallet in <a href="/settings" className="pv-lk">Settings</a>.</p>
              </div>

              <div className="ag-dialog__acts">
                <button type="button" className="pv-btn pv-btn--accent pv-btn--sm" onClick={closeDialog}>
                  <span className="zo-t">Done</span>
                </button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
