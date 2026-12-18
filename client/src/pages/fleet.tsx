import { apiErrorMessage } from "@/lib/api-error";
import { useState, useEffect } from "react";
import { BrandLogo } from "@/components/pv/brand";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { AlertTriangle, Bot, Link2, Search, Settings2, ShieldCheck } from "lucide-react";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { StatusIndicator } from "@/components/status-indicator";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentMark } from "@/components/pv/agent-mark";
import { FleetLoading, ScoreDial, SplitBar, type FleetTone } from "@/components/fleet-ui";
import { formatDistanceToNow } from "date-fns";
import { FleetConstellation } from "@/components/pv/fleet-constellation";

type Alignment = Record<"total_anchors" | "linked_count" | "linked_within_1h" | "pending_count"
  | "mismatch_count" | "flagged_mismatch_count", number>
  & { alignment_rate: number | null; avg_alignment_score: number | null };

interface FleetResponse {
  org_prefix?: string;
  fleet_slug?: string;
  fleet_name?: string;
  fleet: Alignment & { agent_count: number; fleet_score: number | null; score_formula: string };
  agents: Array<Alignment & { wallet_address: string; agent_name: string | null; last_anchor_at: string | null }>;
  note?: string;
}

function truncateWallet(addr: string) {
  return `${addr.slice(0, 10)}…${addr.slice(-6)}`;
}

function rateTone(rate: number | null): FleetTone {
  if (rate === null) return "mute";
  if (rate >= 80) return "ok";
  if (rate >= 50) return "warn";
  return "bad";
}

const lookups = {
  slug: { param: "fleet", valid: /^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/ },
  prefix: { param: "org", valid: /^[1-9A-HJ-NP-Za-km-z]{4,44}$/ },
};
type FleetMode = keyof typeof lookups;

function lookupFromUrl() {
  const params = new URLSearchParams(window.location.search);
  for (const mode of ["slug", "prefix"] as const) {
    const value = params.get(lookups[mode].param);
    if (value !== null) return { mode, value };
  }
  return null;
}

const emptyLookup = { mode: "prefix" as const, value: "" };

export default function FleetPage() {
  const { isAuthenticated } = useWalletAuth();
  const [, navigate] = useLocation();
  const [query, setQuery] = useState(lookupFromUrl);
  const [{ mode, value: orgInput }, setDraft] = useState(query ?? emptyLookup);

  useEffect(() => {
    document.title = "Fleet alignment · Kallido";
    function restore() {
      const previous = lookupFromUrl();
      setDraft(previous ?? emptyLookup);
      setQuery(previous);
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  const normalizeLookup = (mode: FleetMode, value: string) => mode === "slug" ? value.trim().toLowerCase() : value.trim();
  const normalizedQuery = query && { ...query, value: normalizeLookup(query.mode, query.value) };
  const validQuery = !!normalizedQuery && lookups[normalizedQuery.mode].valid.test(normalizedQuery.value);
  const invalidLinkMessage = query && !validQuery
    ? query.mode === "slug"
      ? "Enter a fleet slug of 3–60 letters, digits and internal hyphens. Then select View fleet."
      : "Enter the first 4–44 characters of a Solana address, then select View fleet."
    : null;

  const { data, isLoading, error } = useQuery<FleetResponse>({
    queryKey: ["/v1/fleets/alignment", normalizedQuery?.mode, normalizedQuery?.value],
    enabled: validQuery,
    queryFn: async () => {
      const param = lookups[normalizedQuery!.mode].param;
      const res = await fetch(`/v1/fleets/alignment?${param}=${encodeURIComponent(normalizedQuery!.value)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(json) || "Could not load fleet alignment");
      return json;
    },
  });

  const trimmedInput = normalizeLookup(mode, orgInput);
  const inputValid = lookups[mode].valid.test(trimmedInput);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputValid) return;
    const target = new URL(window.location.href);
    target.search = new URLSearchParams({ [lookups[mode].param]: trimmedInput }).toString();
    if (target.href !== window.location.href) window.history.pushState(null, "", target);
    setQuery({ mode, value: trimmedInput });
  };

  const modeClass = (m: FleetMode) =>
    `fl-seg__b${mode === m ? " is-on bg-muted" : ""}`;

  return (
    <div className="pv-page overflow-x-clip fl-page">
      <a href="#main-content" className="pv-skip">Skip to content</a>
      <header
        className="pv-toolbar fl-nav"
        data-brand-surface="dark"
        data-brand-logo="dark"
        data-brand-fonts="Libre Baskerville|DM Sans|IBM Plex Mono"
        data-brand-palette="ledger"
      >
        <div className="fl-nav__in">
          <Link href="/" data-testid="nav-brand" className="fl-nav__brand">
            <BrandLogo />
          </Link>
          <nav className="fl-nav__links" aria-label="Fleet navigation">
            <Link href="/alignment" aria-label="Alignment" className="pv-lk" data-testid="link-nav-alignment">Alignment</Link>
            <Link href="/rankings" aria-label="Rankings" className="pv-lk">Rankings</Link>
            {isAuthenticated && (
              <Link href="/fleets" aria-label="Manage my fleets" className="pv-btn pv-btn--line pv-btn--sm fl-nav__manage">
                <Settings2 aria-hidden="true" />
                <span className="zo-t fl-hide-sm">Manage my fleets</span>
              </Link>
            )}
          </nav>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="fl-main">
        <section className="fl-hero">
          <div className="fl-wrap fl-hero__in">
            <div>
              <div className="pv-eyebrow">Fleet view</div>
              <h1 className="pv-display fl-hero__t">Fleet alignment</h1>
              <p className="pv-lede fl-hero__p">
                Look up a registered fleet or a wallet prefix to compare public agents’ alignment rates and the combined score.
              </p>
            </div>

            <form onSubmit={submit} className="fl-lookup">
              <p className="fl-lookup__head"><span className="zo-t">§ Look up a fleet</span></p>
              <label className="sr-only" htmlFor="fleet-lookup">Fleet identifier</label>
              <div className="fl-seg" role="group" aria-label="Lookup mode">
                <button type="button" className={modeClass("prefix")} aria-pressed={mode === "prefix"} data-testid="fleet-find-prefix" onClick={() => setDraft({ mode: "prefix", value: orgInput })}>
                  <span className="zo-t">Wallet prefix</span>
                </button>
                <button type="button" className={modeClass("slug")} aria-pressed={mode === "slug"} data-testid="fleet-find-slug" onClick={() => setDraft({ mode: "slug", value: orgInput })}>
                  <span className="zo-t">Fleet name</span>
                </button>
              </div>
              <div className="fl-input">
                <Search aria-hidden="true" />
                <Input
                  id="fleet-lookup"
                  data-testid="fleet-prefix"
                  aria-describedby={invalidLinkMessage ? "fleet-link-validation" : undefined}
                  aria-invalid={!!invalidLinkMessage && !inputValid}
                  placeholder={mode === "slug"
                    ? "Fleet slug (e.g. review-fleet-demo)"
                    : "Wallet prefix (e.g. 7xKXtg2C)"}
                  value={orgInput}
                  onChange={(e) => setDraft({ mode, value: e.target.value })}
                />
              </div>
              <button type="submit" className="pv-btn pv-btn--accent pv-btn--block" data-testid="fleet-search" disabled={!inputValid}>
                <span className="zo-t">View fleet</span><span className="pv-arr">→</span>
              </button>
            </form>
          </div>
        </section>

        <div className="fl-wrap fl-body">
          {invalidLinkMessage && (
            <div role="alert" className="fl-notice" style={{ borderColor: "hsl(var(--status-warning) / .4)", background: "hsl(var(--status-warning) / .1)" }}>
              <AlertTriangle aria-hidden="true" />
              <StatusIndicator status="warning" as="p" id="fleet-link-validation" className="text-sm" data-testid="fleet-input-error">
                {invalidLinkMessage}
              </StatusIndicator>
            </div>
          )}

          {!query && (
            <section className="fl-empty">
              <FleetConstellation />
              <div>
                <p className="fl-empty__t">
                  Enter a prefix or fleet slug to see public members.
                </p>
                <p className="fl-empty__p">
                  A prefix matches the start of each wallet address. A named fleet uses the member wallets registered with{" "}
                  <code>POST /v1/fleets</code>. Only public profiles appear here.
                </p>
              </div>
            </section>
          )}

          {query && isLoading && <FleetLoading label="Loading fleet" />}

          {query && error instanceof Error && (
            <div className="fl-notice fl-notice--center" style={{ borderColor: "hsl(var(--status-warning) / .4)", background: "hsl(var(--status-warning) / .1)" }}>
              <AlertTriangle aria-hidden="true" />
              <StatusIndicator status="warning" as="p" className="text-sm" data-testid="fleet-request-error">{error.message}</StatusIndicator>
            </div>
          )}

          {query && data && (
            <>
              <section className="fl-summary" aria-label="Fleet summary">
                <div className="fl-summary__score">
                  <ScoreDial score={data.fleet.fleet_score} />
                  <div className="fl-summary__id">
                    <p className="fl-k">Fleet score</p>
                    <p className="fl-summary__name" data-testid="fleet-selected-prefix">
                      {data.fleet_slug ? (data.fleet_name || data.fleet_slug) : `${data.org_prefix}…`}
                    </p>
                    {data.fleet_slug && (
                      <p className="fl-mono-s" data-testid="fleet-selected-slug">{data.fleet_slug}</p>
                    )}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button type="button" className="fl-how">How is this computed?</button>
                      </TooltipTrigger>
                      <TooltipContent side="bottom" className="max-w-xs text-center">
                        {data.fleet.score_formula}. Alignment measures mature intents with an outcome linked within one hour.
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
                <div className="fl-summary__stats">
                  <div className="fl-tiles">
                    <div className="fl-tile">
                      <p className="fl-tile__k"><Bot aria-hidden="true" /><span className="zo-t">Agents</span></p>
                      <p className="pv-stat fl-tile__v">{data.fleet.agent_count}</p>
                    </div>
                    <div className="fl-tile">
                      <p className="fl-tile__k"><ShieldCheck aria-hidden="true" /><span className="zo-t">Intent records</span></p>
                      <p className="pv-stat fl-tile__v">{data.fleet.total_anchors}</p>
                    </div>
                    <div className="fl-tile">
                      <p className="fl-tile__k"><Link2 aria-hidden="true" /><span className="zo-t">Alignment rate</span></p>
                      <p className={`pv-stat fl-tile__v fl-c-${rateTone(data.fleet.alignment_rate)}`} data-testid="fleet-alignment-rate">
                        {data.fleet.alignment_rate !== null ? `${data.fleet.alignment_rate}%` : "—"}
                      </p>
                    </div>
                    <div className="fl-tile">
                      <p className="fl-tile__k"><AlertTriangle aria-hidden="true" /><span className="zo-t">Mismatches</span></p>
                      <p className={`pv-stat fl-tile__v${data.fleet.mismatch_count > 0 ? " fl-c-bad" : ""}`} data-testid="stat-fleet-mismatch">
                        {data.fleet.mismatch_count}
                      </p>
                    </div>
                  </div>
                  <SplitBar
                    label="Intent records by outcome"
                    parts={[
                      { label: "Linked", value: data.fleet.linked_count, tone: "ok" },
                      { label: "Pending", value: data.fleet.pending_count, tone: "warn" },
                      { label: "Mismatches", value: data.fleet.mismatch_count, tone: "bad" },
                    ]}
                  />
                </div>
              </section>

              {data.agents.length === 0 ? (
                <section className="fl-empty fl-empty--compact">
                  <Bot className="fl-empty__icon" aria-hidden="true" />
                  <div>
                    <p className="fl-empty__t">
                      {data.fleet_slug
                        ? "This fleet has no members with public profiles."
                        : "No visible agents use this wallet prefix."}
                    </p>
                    <p className="fl-empty__p">
                      Agents opt in by setting <code>is_public_profile = true</code>{" "}
                      via <code>PATCH /api/user/agent-profile</code>.
                    </p>
                  </div>
                </section>
              ) : (
                <div className="fl-table-wrap">
                  <table className="pv-table fl-table">
                    <thead>
                      <tr>
                        <th>Agent</th>
                        <th className="fl-r">Intent records</th>
                        <th className="hidden fl-r sm:table-cell">Linked</th>
                        <th className="fl-r">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="cursor-help">Alignment</span>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="max-w-xs text-center">
                              Percentage of mature intents linked to a result within one hour.
                            </TooltipContent>
                          </Tooltip>
                        </th>
                        <th className="hidden fl-r md:table-cell">Avg score</th>
                        <th className="hidden fl-c md:table-cell">Pending</th>
                        <th className="fl-c">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="cursor-help">Mismatches</span>
                            </TooltipTrigger>
                            <TooltipContent side="top" className="max-w-xs text-center">
                              Intent records still missing a linked outcome at the end of the alignment window.
                            </TooltipContent>
                          </Tooltip>
                        </th>
                        <th className="hidden fl-r lg:table-cell">Last anchor</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.agents.map((agent) => (
                        <tr
                          key={agent.wallet_address}
                          className="fl-row"
                          tabIndex={0}
                          role="link"
                          aria-label={`View ${agent.agent_name || "Unnamed agent"} profile (${agent.wallet_address})`}
                          onClick={() => navigate("/agent/" + agent.wallet_address)}
                          onKeyDown={event => {
                            if (!["Enter", " "].includes(event.key)) return;
                            event.preventDefault();
                            event.currentTarget.click();
                          }}
                        >
                          <td>
                            <div className="fl-agent">
                              <AgentMark wallet={agent.wallet_address} size={28} />
                              <div className="fl-agent__b">
                                <p className="fl-agent__n">{agent.agent_name || "Unnamed agent"}</p>
                                <p className="fl-mono-s">{truncateWallet(agent.wallet_address)}</p>
                              </div>
                            </div>
                          </td>
                          <td className="fl-r fl-num">{agent.total_anchors}</td>
                          <td className="hidden fl-r fl-num sm:table-cell">{agent.linked_count}</td>
                          <td className="fl-r">
                            <span className={`fl-rate fl-c-${rateTone(agent.alignment_rate)}`}>
                              <span className="fl-rate__bar" aria-hidden="true"><span style={{ width: `${agent.alignment_rate ?? 0}%` }} /></span>
                              <span className="fl-num fl-rate__v">{agent.alignment_rate !== null ? `${agent.alignment_rate}%` : "—"}</span>
                            </span>
                          </td>
                          <td className="hidden fl-r fl-num md:table-cell">
                            {agent.avg_alignment_score !== null ? agent.avg_alignment_score : "—"}
                          </td>
                          <td className="hidden fl-c fl-num md:table-cell">{agent.pending_count}</td>
                          <td className="fl-c">
                            {agent.mismatch_count > 0 ? (
                              <span className="pv-tag pv-tag--bad"><span className="zo-t">{agent.mismatch_count}</span></span>
                            ) : (
                              <span className="fl-muted fl-num">0</span>
                            )}
                          </td>
                          <td className="hidden fl-r fl-muted lg:table-cell">
                            {agent.last_anchor_at
                              ? formatDistanceToNow(new Date(agent.last_anchor_at), { addSuffix: true })
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <section className="fl-callout">
                <span className="fl-callout__ic" aria-hidden="true"><ShieldCheck /></span>
                <div>
                  <p className="fl-callout__t">Check intent before delegating</p>
                  <p className="fl-callout__p">
                    An orchestrator can pause delegation until it finds a current intent. Call the{" "}
                    <code>require_intent</code>{" "}
                    tool before assigning work. Inspect{" "}
                    <code>{`{ permitted, intent_record_id }`}</code>{" "}
                    to decide whether to proceed.
                  </p>
                  <Link href="/alignment" className="pv-btn pv-btn--line pv-btn--sm fl-callout__a">
                    <span className="zo-t">Alignment guide</span><span className="pv-arr">→</span>
                  </Link>
                </div>
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
