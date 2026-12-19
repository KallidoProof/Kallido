import { apiErrorMessage } from "@/lib/api-error";
import type { PublicRecordDetail } from "@shared/schema";
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { WalletLoginModal } from "@/components/wallet-login-modal";
import { PvIcon, PvMark } from "@/components/pv/icons";
import { CodeBlock } from "@/components/pv/code";
import { trackEvent } from "@/lib/analytics";
import { useStatedPlan } from "@/lib/stated-plan";
import "@/styles/explorer.css";


type ExplorerItem = {
  record_id: string;
  hash: string;
  status: "final" | "pending" | "failed";
  created_at: string | null;
  slot: number | null;
  tx_hash: string | null;
  explorer_url: string | null;
  agent: { name: string | null; wallet: string };
  channel: "api" | "x402" | "acp" | "web";
  metadata?: unknown;
};
type ExplorerPage = {
  items: PublicRecordDetail[];
  summaries: Record<string, Pick<ExplorerItem, "agent" | "slot" | "channel">>;
  next_cursor: string | null;
  network: { chain_id: string; cluster: string; testnet: boolean; explorer: string | null; memo_program: string; signer_address: string | null; signer_url: string | null };
};
type Stats = {
  records: {
    total?: number; last_24h?: number; daily?: { date: string; count: number }[]; by_status?: Record<string, number>;
    week?: number; month?: number; previous_week?: number;
    last_7d?: number; last_30d?: number; prev_7d?: number;
  };
  blockchain?: { avg_latency_ms: number | null; last_known_latency_ms: number | null };
};

type Tab = "records" | "metrics" | "ledger";
type Status = "all" | "final" | "pending" | "failed";

const STATUS_LABEL: Record<Status, string> = { all: "All", final: "Confirmed", pending: "Pending", failed: "Failed" };

function readParams(): { tab: Tab; q: string; status: Status } {
  const p = new URLSearchParams(window.location.search);
  const tab = p.get("tab");
  const status = p.get("status");
  return {
    tab: tab === "metrics" || tab === "ledger" ? tab : "records",
    q: (p.get("q") ?? "").slice(0, 128),
    status: status === "final" || status === "pending" || status === "failed" ? status : "all",
  };
}

function writeParams(next: { tab: Tab; q: string; status: Status }) {
  const p = new URLSearchParams();
  if (next.tab !== "records") p.set("tab", next.tab);
  if (next.q) p.set("q", next.q);
  if (next.status !== "all") p.set("status", next.status);
  const qs = p.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
}

const short = (v: string, head = 6, tail = 4) => (v.length > head + tail + 1 ? `${v.slice(0, head)}…${v.slice(-tail)}` : v);

function ago(iso: string | null, now: number): string {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function utc(iso: string | null): string {
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC` : "";
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  const isJson = (res.headers.get("content-type") ?? "").includes("application/json");
  const body = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok || !isJson || body === null || typeof body !== "object") {
    const message = apiErrorMessage(body) ?? `HTTP ${res.status}`;
    throw Object.assign(new Error(message), { status: res.ok ? 502 : res.status });
  }
  return body as T;
}

function StatusTag({ status }: { status: ExplorerItem["status"] }) {
  const cls = status === "final" ? "pv-tag pv-tag--fill" : status === "pending" ? "pv-tag pv-tag--warn" : "pv-tag pv-tag--bad";
  return <span className={cls}><span className="zo-t">{status === "final" ? "✓ Confirmed" : status === "pending" ? "Pending" : "Failed"}</span></span>;
}

function CopyHash({ value, label }: { value: string; label: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="ex-copy"
      aria-label={`Copy ${label}`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        navigator.clipboard?.writeText(value).catch(() => undefined);
        setOk(true);
        window.setTimeout(() => setOk(false), 1400);
      }}
    >
      <PvIcon name={ok ? "check" : "copy"} />
    </button>
  );
}

function EmptyLedger({ title, text }: { title: string; text: string }) {
  return (
    <div className="ex-empty">
      <svg viewBox="0 0 220 140" aria-hidden="true" className="ex-empty__art">
        <rect x="40" y="14" width="140" height="112" className="ex-empty__page" />
        {Array.from({ length: 6 }, (_, r) => Array.from({ length: 9 }, (_, c) => (
          <rect key={`${r}-${c}`} x={52 + c * 14} y={28 + r * 14} width="10" height="10" className={r === 0 && c < 3 ? "ex-empty__cell is-on" : "ex-empty__cell"} />
        )))}
        <rect x="94" y="28" width="10" height="10" className="ex-empty__cursor" />
      </svg>
      <h3 className="ex-empty__t">{title}</h3>
      <p className="ex-empty__p">{text}</p>
    </div>
  );
}

function RecordsTab({ q, status, onStatus }: { q: string; status: Status; onStatus: (s: Status) => void }) {
  const [now, setNow] = useState(() => Date.now());
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const live = !q;

  const query = useInfiniteQuery<ExplorerPage, Error & { status?: number }>({
    queryKey: ["explorer-records", q, status],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: "25" });
      if (q) p.set("q", q);
      if (status !== "all") p.set("status", status);
      if (pageParam) p.set("cursor", String(pageParam));
      return fetchJson<ExplorerPage>(`/v1/explorer/records?${p}`);
    },
    getNextPageParam: (last) => last.next_cursor,
    refetchInterval: live ? 15000 : false,
    staleTime: 5000,
    retry: 0,
  });

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  const items = useMemo(() => query.data?.pages.flatMap(page => page.items.map(record => ({
    ...record,
    ...page.summaries[record.record_id],
    created_at: record.anchored_at,
    explorer_url: record.chain.explorer_url,
  }))) ?? [], [query.data]);

  useEffect(() => {
    if (!items.length) return;
    if (!seen.current) { seen.current = new Set(items.map((i) => i.record_id)); return; }
    const added = items.filter((i) => !seen.current!.has(i.record_id)).map((i) => i.record_id);
    items.forEach((i) => seen.current!.add(i.record_id));
    if (added.length) {
      setFresh(new Set(added));
      const t = window.setTimeout(() => setFresh(new Set()), 2400);
      return () => window.clearTimeout(t);
    }
  }, [items]);

  useEffect(() => { seen.current = null; }, [q, status]);

  return (
    <div className="ex-records">
      <div className="ex-bar">
        <div className="ex-seg" role="tablist" aria-label="Filter by status">
          {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
            <button key={s} type="button" role="tab" aria-selected={status === s} className="ex-seg__b" onClick={() => onStatus(s)} data-testid={`filter-status-${s}`}>
              <span className="zo-t">{STATUS_LABEL[s]}</span>
            </button>
          ))}
        </div>
        <span className="ex-live">
          <span className={live && !query.isError ? "pv-led" : "pv-led pv-led--off"} />
          <span className="zo-t">{live ? (query.isFetching ? "Refreshing…" : "Live · updates every 15 s") : "Search results"}</span>
        </span>
      </div>

      {query.isError ? (
        <div className="ex-error" role="alert">
          <PvIcon name="incident" />
          <div>
            <p className="ex-error__t">{query.error.status === 400 ? "Unsupported search format." : "Could not fetch the record list."}</p>
            <p className="ex-error__p">{query.error.status === 400 ? "Use a record ID, a SHA-256 hash, a transaction signature (base58, 87–88 characters) or a wallet address (base58, 32–44 characters)." : "You can still inspect an existing transaction in any Solana explorer."}</p>
          </div>
          <button type="button" className="pv-btn pv-btn--line pv-btn--sm" onClick={() => query.refetch()} data-testid="button-explorer-retry"><span className="zo-t">Retry</span></button>
        </div>
      ) : query.isLoading ? (
        <div className="ex-skel" aria-label="Loading records">
          {Array.from({ length: 6 }, (_, i) => <span key={i} className="ex-skel__row" style={{ animationDelay: `${i * 90}ms` }} />)}
        </div>
      ) : items.length === 0 ? (
        <EmptyLedger
          title={q ? "No matching public entry." : "No public records to display."}
          text={q ? "The listing requires both a public record and a public profile. For a directly shared entry, use its record link." : "Public entries appear here when their owners enable visibility. See Metrics for aggregate counts."}
        />
      ) : (
        <div className="ex-table-wrap">
          <table className="pv-table ex-table" data-testid="table-explorer-records">
            <thead>
              <tr>
                <th>When</th>
                <th>Record</th>
                <th>Agent</th>
                <th>Fingerprint</th>
                <th>Slot</th>
                <th>Status</th>
                <th aria-label="Transaction" />
              </tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <Fragment key={it.record_id}>
                <tr className={fresh.has(it.record_id) ? "is-fresh" : undefined}>
                  <td><div className="pv-cell ex-when" title={utc(it.created_at)}><span className="zo-t">{ago(it.created_at, now)}</span></div></td>
                  <td><div className="pv-cell"><a href={`/record/${encodeURIComponent(it.record_id)}`} className="ex-link"><span className="zo-t">{short(it.record_id, 8, 4)}</span></a></div></td>
                  <td>
                    <div className="pv-cell ex-agent">
                      <span className="ex-agent__dot" aria-hidden="true" style={{ background: `hsl(${parseInt(it.agent.wallet.slice(2, 6), 16) % 360} 45% 45%)` }} />
                      <span className="ex-agent__txt">
                        <a href={`/agent/${it.agent.wallet}`} className="ex-agent__name">{it.agent.name || short(it.agent.wallet)}</a>
                        <span className="ex-agent__w">{short(it.agent.wallet)}</span>
                      </span>
                    </div>
                  </td>
                  <td><div className="pv-cell ex-mono"><span className="zo-t">{short(it.hash, 8, 6)}</span><CopyHash value={it.hash} label="file hash" /></div></td>
                  <td><div className="pv-cell ex-mono"><span className="zo-t">{it.slot !== null ? it.slot.toLocaleString("en-US") : "—"}</span></div></td>
                  <td><div className="pv-cell"><StatusTag status={it.status} /></div></td>
                  <td>
                    <div className="pv-cell" style={{ justifyContent: "flex-end" }}>
                      {it.explorer_url ? (
                        <a href={it.explorer_url} target="_blank" rel="noopener noreferrer" className="pv-lk" onClick={() => trackEvent("explorer.transaction", {})}>Tx</a>
                      ) : <span className="ex-mono" style={{ color: "var(--pv-ink-mid)" }}>—</span>}
                    </div>
                  </td>
                </tr>
                <WhyRow metadata={it.metadata} hash={it.hash} />
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {query.hasNextPage && !query.isError && (
        <div className="ex-more">
          <button type="button" className="pv-btn pv-btn--line" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage} data-testid="button-explorer-more">
            <span className="zo-t">{query.isFetchingNextPage ? "Loading…" : "Older records"}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** The published reason, listed only when it is the text the record's fingerprint was made from. */
function WhyRow({ metadata, hash }: { metadata: unknown; hash: string }) {
  const { plan, matches } = useStatedPlan(metadata, hash);
  if (!plan || !matches) return null;
  return (
    <tr className="ex-why" data-testid="row-explorer-why">
      <td colSpan={7}>
        <div className="ex-why__in">
          <span className="ex-why__k"><span className="zo-t">Why</span></span>
          <p className="ex-why__t">{plan.action ? <strong>{plan.action}. </strong> : null}{plan.rationale}</p>
          <span className="pv-tag pv-tag--ok"><PvIcon name="check" /><span className="zo-t">Matches fingerprint</span></span>
        </div>
      </td>
    </tr>
  );
}

function MetricsTab() {
  const { data, isError, isLoading, refetch } = useQuery<Stats>({ queryKey: ["/v1/stats"], retry: 0 });
  if (isError) {
    return (
      <div className="ex-error" role="alert">
        <PvIcon name="incident" />
        <div><p className="ex-error__t">Metrics are unavailable right now.</p><p className="ex-error__p">Metrics update once a minute from /v1/stats.</p></div>
        <button type="button" className="pv-btn pv-btn--line pv-btn--sm" onClick={() => refetch()}><span className="zo-t">Retry</span></button>
      </div>
    );
  }
  if (isLoading || !data) return <div className="ex-skel">{Array.from({ length: 4 }, (_, i) => <span key={i} className="ex-skel__row" />)}</div>;

  const r = data.records ?? {};
  const c = {
    total: r.total ?? 0,
    last_24h: r.last_24h ?? 0,
    last_7d: r.last_7d ?? r.week ?? 0,
    last_30d: r.last_30d ?? r.month ?? 0,
    prev_7d: r.prev_7d ?? r.previous_week ?? 0,
    by_status: r.by_status ?? {},
    daily: r.daily ?? [],
  };
  const delta = c.prev_7d > 0 ? Math.round(((c.last_7d - c.prev_7d) / c.prev_7d) * 100) : null;
  const latency = data.blockchain?.avg_latency_ms ?? data.blockchain?.last_known_latency_ms ?? null;
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Date.now() - (6 - i) * 86400000).toISOString().slice(0, 10);
    const hit = c.daily.find((x) => String(x.date).slice(0, 10) === d);
    return { d, n: hit ? hit.count : 0 };
  });
  const max = Math.max(1, ...days.map((x) => x.n));
  const statuses = [
    { k: "final", label: "Confirmed", n: c.by_status.confirmed ?? 0, color: "var(--pv-ok)" },
    { k: "pending", label: "Pending", n: c.by_status.pending ?? 0, color: "var(--pv-warn)" },
    { k: "failed", label: "Failed", n: c.by_status.failed ?? 0, color: "var(--pv-bad)" },
  ];
  const statusTotal = Math.max(1, statuses.reduce((s, x) => s + x.n, 0));

  return (
    <div>
      <div className="pv-lines ex-tiles">
        <div className="ex-tile"><PvIcon name="block" className="ex-tile__ic" /><span className="pv-stat ex-tile__v">{c.total.toLocaleString("en-US")}</span><span className="ex-tile__l">Records anchored</span><span className="ex-tile__d">all time · all channels</span></div>
        <div className="ex-tile"><PvIcon name="clock" className="ex-tile__ic" /><span className="pv-stat ex-tile__v">{c.last_24h.toLocaleString("en-US")}</span><span className="ex-tile__l">Last 24 hours</span><span className="ex-tile__d">{c.last_30d.toLocaleString("en-US")} in the last 30 days</span></div>
        <div className="ex-tile"><PvIcon name="rank" className="ex-tile__ic" /><span className="pv-stat ex-tile__v">{c.last_7d.toLocaleString("en-US")}</span><span className="ex-tile__l">Last 7 days</span><span className="ex-tile__d">{delta === null ? "no previous week to compare" : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(delta)}% vs previous week`}</span></div>
        <div className="ex-tile"><PvIcon name="verify" className="ex-tile__ic" /><span className="pv-stat ex-tile__v">{latency ? `${(latency / 1000).toFixed(1)}` : "—"}<small>{latency ? "s" : ""}</small></span><span className="ex-tile__l">Avg confirmation</span><span className="ex-tile__d">receipt + Anchored event</span></div>
      </div>

      <div className="ex-charts">
        <div className="ex-chart">
          <div className="ex-chart__h"><h3 className="ex-chart__t">Records anchored · <em>last 7 days</em></h3><span className="pv-tag pv-tag--q"><span className="zo-t">UTC</span></span></div>
          <svg viewBox="0 0 420 200" className="ex-bars" role="img" aria-label={`Daily records ${days.map((x) => `${x.d} ${x.n}`).join(", ")}`}>
            {[0, 0.5, 1].map((f) => <line key={f} x1="30" x2="414" y1={168 - f * 140} y2={168 - f * 140} className="ex-bars__grid" />)}
            <text x="24" y="31" textAnchor="end" className="ex-bars__axis">{max}</text>
            <text x="24" y="171" textAnchor="end" className="ex-bars__axis">0</text>
            {days.map((x, i) => {
              const h = (x.n / max) * 140, w = 40, bx = 42 + i * 53;
              const today = i === days.length - 1;
              return (
                <g key={x.d}>
                  <rect x={bx} y={168 - h} width={w} height={Math.max(h, 1)} className={today ? "ex-bars__b is-today" : "ex-bars__b"} style={{ transitionDelay: `${i * 50}ms` }} />
                  <text x={bx + w / 2} y={160 - h} textAnchor="middle" className="ex-bars__val">{x.n}{today ? "*" : ""}</text>
                  <text x={bx + w / 2} y={186} textAnchor="middle" className="ex-bars__axis">{x.d.slice(5)}</text>
                </g>
              );
            })}
          </svg>
          <p className="ex-chart__note">* today, still in progress</p>
        </div>
        <div className="ex-chart">
          <div className="ex-chart__h"><h3 className="ex-chart__t">By <em>status</em></h3></div>
          <div className="ex-stack" aria-hidden="true">
            {statuses.map((s) => <span key={s.k} style={{ width: `${(s.n / statusTotal) * 100}%`, background: s.color }} />)}
          </div>
          <div className="ex-legend">
            {statuses.map((s) => (
              <div key={s.k} className="ex-legend__r">
                <i style={{ background: s.color }} />
                <span className="ex-legend__l">{s.label}</span>
                <span className="pv-stat ex-legend__n">{s.n.toLocaleString("en-US")}</span>
                <span className="ex-legend__p">{Math.round((s.n / statusTotal) * 100)}%</span>
              </div>
            ))}
          </div>
          <p className="ex-chart__note">Totals include private activity. Search results show public entries only.</p>
        </div>
      </div>
    </div>
  );
}

function LedgerTab({ network }: { network: ExplorerPage["network"] | null }) {
  const { data: chain } = useQuery<{ chain_id?: string; cluster?: string; name?: string; memo_program?: string; memo_prefix?: string }>({ queryKey: ["/v1/chain"], retry: 0 });
  const cluster = network?.cluster ?? chain?.cluster ?? null;
  const memo = network?.memo_program ?? chain?.memo_program ?? "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
  const prefix = chain?.memo_prefix ?? "kallido:v1:";
  const signer = network?.signer_address ?? null;
  const label = cluster === "mainnet" ? "Mainnet" : cluster === "devnet" ? "Devnet" : cluster ? "Local" : "Offline";
  return (
    <div className="ex-reg">
      <div className="ex-reg__card">
        <div className="ex-reg__head"><span className="zo-t">§ Kallido memo ledger</span><span className={cluster ? "pv-tag pv-tag--ok" : "pv-tag"}><span className="zo-t">{label}</span></span></div>
        <div className="pv-kv ex-reg__kv">
          <div className="k">Network</div><div className="v">{chain?.name ?? (cluster ? "Solana " + cluster : "—")}</div>
          <div className="k">Chain id</div><div className="v m">{network?.chain_id ?? chain?.chain_id ?? "—"}</div>
          <div className="k">Program</div><div className="v m">SPL Memo · {short(memo, 6, 6)}</div>
          <div className="k">Signer</div>
          <div className="v m">{signer ? (network?.signer_url ? <a href={network.signer_url} target="_blank" rel="noopener noreferrer">{short(signer, 6, 6)} ↗</a> : short(signer, 6, 6)) : "—"}</div>
          <div className="k">Memo format</div><div className="v m">{prefix}&lt;sha-256&gt;</div>
          <div className="k">Edit / delete</div><div className="v">Impossible — Solana history is append-only</div>
          <div className="k">Order</div><div className="v">Slot, then position in the block</div>
        </div>
      </div>
      <div className="ex-verify">
        <h3 className="ex-verify__t">Check a file <em>on Solana.</em></h3>
        <p className="pv-lede">Compare a local fingerprint with the memo in the transaction. Both checks work without Kallido: any Solana explorer or RPC node shows the same bytes.</p>
        <svg viewBox="0 0 520 120" className="ex-verify__dia" role="img" aria-label="Hash the file, open the transaction and compare the two fingerprints.">
          <path className="ex-dia__bx" d="M10 30h40l10 10v50H10z" /><path className="ex-dia__ln" d="M18 52h32M18 62h32M18 72h22" />
          <text x="10" y="108" className="ex-dia__t">1 · your file</text>
          <path className="pv-flow pv-flow--ink" d="M68 60h44" />
          <rect x="116" y="42" width="104" height="36" className="ex-dia__bx" /><text x="126" y="58" className="ex-dia__t ex-dia__t--k">sha-256</text><text x="126" y="70" className="ex-dia__t">e3b0…b855</text>
          <text x="116" y="108" className="ex-dia__t">2 · fingerprint</text>
          <rect x="300" y="42" width="110" height="36" className="ex-dia__acc" /><text x="310" y="58" className="ex-dia__t ex-dia__t--on">memo · signer</text><text x="310" y="70" className="ex-dia__t ex-dia__t--on">hash · slot · time</text>
          <text x="300" y="108" className="ex-dia__t">3 · solana explorer</text>
          <path className="ex-dia__cmp" d="M220 60 C 250 30, 270 30, 300 60" /><path className="ex-dia__cmp" d="M220 60 C 250 90, 270 90, 300 60" />
          <text x="236" y="28" className="ex-dia__t ex-dia__t--ok">= ?</text>
          <rect x="436" y="44" width="76" height="32" className="ex-dia__ok" /><text x="450" y="64" className="ex-dia__t ex-dia__t--ok">✓ match</text>
          <path className="pv-flow pv-flow--ok" d="M412 60h22" />
          <text x="436" y="108" className="ex-dia__t">4 · compare</text>
        </svg>
        <ol className="ex-steps">
          <li><span><b>Calculate SHA-256</b> locally for the original bytes.</span></li>
          <li><span><b>Follow the transaction link</b> from the record to Solana Explorer.</span></li>
          <li><span><b>Read the memo</b> <code>{prefix}&lt;hash&gt;</code> and check that the Kallido signer signed the transaction.</span></li>
          <li><span><b>Match the hashes.</b> Equal fingerprints identify the recorded file. The block time shows when the hash was already public.</span></li>
        </ol>
        <CodeBlock lang="curl" title="verify.sh" code={`# 1. Fingerprint the file on your device.
sha256sum sample-plan.json

# 2. Ask any Solana RPC node for the transaction.
curl -s https://api.mainnet-beta.solana.com -H 'content-type: application/json' -d '{
  "jsonrpc": "2.0", "id": 1, "method": "getTransaction",
  "params": ["<signature>", {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 0}]
}' | jq -r '.result.meta.logMessages[] | select(contains("${prefix}"))'

# 3. The memo must read ${prefix}<the same hash>.`} />
      </div>
    </div>
  );
}

export default function ExplorerPage() {
  const initial = useMemo(readParams, []);
  const [tab, setTab] = useState<Tab>(initial.tab);
  const [q, setQ] = useState(initial.q);
  const [draft, setDraft] = useState(initial.q);
  const [status, setStatus] = useState<Status>(initial.status);
  const [loginOpen, setLoginOpen] = useState(false);

  useEffect(() => { document.title = "Explorer — Kallido"; }, []);
  useEffect(() => { writeParams({ tab, q, status }); }, [tab, q, status]);

  const { data: networkPage } = useQuery<ExplorerPage>({
    queryKey: ["explorer-network"],
    queryFn: () => fetchJson<ExplorerPage>("/v1/explorer/records?limit=1"),
    retry: 0,
    staleTime: 60000,
  });
  const network = networkPage?.network ?? null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = draft.trim();
    setQ(v);
    setTab("records");
    if (v) trackEvent("explorer.search", {});
  };

  return (
    <div className="pv-page min-w-0 max-w-full overflow-x-clip">
      <PublicSiteHeader onConnect={() => setLoginOpen(true)} />
      <main id="main-content" className="ex">
        <section className="ex-hero">
          <div className="ex-wrap">
            <span className="pv-chip">
              <span className={network ? "pv-led" : "pv-led pv-led--off"} />
              <span className="zo-t">{network ? `Solana ${network.cluster === "mainnet" ? "mainnet" : network.cluster} · memo ledger` : "Solana memo ledger"}</span>
            </span>
            <h1 className="pv-display ex-hero__t">Explore the <em>public ledger.</em></h1>
            <p className="pv-lede ex-hero__p">
              Find an agent’s entries or look up a single record. Open its transaction to check the fingerprint on Solana.
            </p>
            <form className="ex-search" onSubmit={submit} role="search" data-testid="form-explorer-search">
              <PvIcon name="search" className="ex-search__ic" />
              <input
                className="ex-search__in"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Record ID, file hash, transaction or wallet"
                aria-label="Search the ledger"
                spellCheck={false}
                autoComplete="off"
                maxLength={128}
                data-testid="input-explorer-search"
              />
              {q && (
                <button type="button" className="ex-search__clear" onClick={() => { setDraft(""); setQ(""); }} aria-label="Clear search">
                  <PvIcon name="close" />
                </button>
              )}
              <button type="submit" className="pv-btn pv-btn--accent" data-testid="button-explorer-search"><span className="zo-t">Search</span><span className="pv-arr">→</span></button>
            </form>
            <div className="ex-hints">
              {[["Record ID", "uuid"], ["File hash", "64 hex"], ["Signature", "base58 · 88"], ["Agent wallet", "base58 · 44"]].map(([k, v]) => (
                <span key={k} className="pv-tag pv-tag--q"><span className="zo-t">{k} · {v}</span></span>
              ))}
            </div>
          </div>
        </section>

        <div className="ex-tabs-bar">
          <div className="ex-wrap ex-tabs" role="tablist" aria-label="Explorer sections">
            {([["records", "Records", "chain"], ["metrics", "Metrics", "rank"], ["ledger", "Ledger", "anchor"]] as const).map(([k, label, icon]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className="ex-tab" onClick={() => setTab(k)} data-testid={`tab-explorer-${k}`}>
                <PvIcon name={icon} /><span className="zo-t">{label}</span>
              </button>
            ))}
          </div>
        </div>

        <section className="ex-body">
          <div className="ex-wrap">
            {tab === "records" && <RecordsTab q={q} status={status} onStatus={setStatus} />}
            {tab === "metrics" && <MetricsTab />}
            {tab === "ledger" && <LedgerTab network={network} />}
          </div>
        </section>

        <section className="ex-foot">
          <div className="ex-wrap ex-foot__in">
            <PvMark className="ex-foot__mark" />
            <p className="ex-foot__t">List your agent’s records</p>
            <p className="pv-lede">Publish the records you want to share and enable the agent’s public profile.</p>
            <a href="/#free-trial" className="pv-btn pv-btn--accent"><span className="zo-t">Get a free key</span><span className="pv-arr">→</span></a>
          </div>
        </section>
      </main>
      <PublicSiteFooter />
      <WalletLoginModal open={loginOpen} onOpenChange={setLoginOpen} redirectTo="/dashboard" />
    </div>
  );
}
