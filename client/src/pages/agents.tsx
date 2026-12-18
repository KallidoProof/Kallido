import { BATCH_RECORD_LIMIT } from "../../../server/limits";
import { useState, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { WalletLoginModal } from "@/components/wallet-login-modal";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon, type PvIconName } from "@/components/pv/icons";
import { AgentMark } from "@/components/pv/agent-mark";
import { CodeBlock } from "@/components/pv/code";
import { QUICKSTART_SNIPPETS } from "@/lib/quickstart-snippets";
import { trackEvent } from "@/lib/analytics";
import "@/styles/devhub.css";


const CALIBRATION_STYLES: Record<string, { cls: string; label: string }> = {
  calibrated: { cls: "pv-tag pv-tag--ok", label: "Calibrated" },
  overconfident: { cls: "pv-tag pv-tag--warn", label: "Overconfident" },
  underconfident: { cls: "pv-tag pv-tag--q", label: "Underconfident" },
};

interface CalibratedEntry {
  walletAddress: string;
  agentName: string | null;
  calibrationLabel: "calibrated" | "overconfident" | "underconfident";
}

interface LeaderboardResponse {
  entries: CalibratedEntry[];
  total: number;
}

type Item = {
  name: string;
  subtitle: string;
  description: string;
  link: string;
  icon: PvIconName;
  badge: string;
  planned?: boolean;
};

const protocols: Item[] = [
  {
    name: "MCP",
    subtitle: "Model Context Protocol",
    description: "Use JSON-RPC tools at /mcp to anchor hashes and inspect records.",
    link: "/mcp",
    icon: "mcp",
    badge: "Protocol",
  },
  {
    name: "x402",
    subtitle: "Pay over HTTP",
    description: "An x402 wallet can authorize a USDC payment on Solana for a new record.",
    link: "https://www.x402.org",
    icon: "coins",
    badge: "Protocol",
  },
  {
    name: "Commerce",
    subtitle: "Commerce API",
    description: "Look up the anchor product, open a checkout, then confirm the payment.",
    link: "/v1/commerce/products",
    icon: "token",
    badge: "Protocol",
  },
  {
    name: "Solana wallet",
    subtitle: "Sign In With Solana",
    description: "Phantom, Solflare or Backpack sign a short message. No transaction, no fee.",
    link: "/anchor",
    icon: "wallet",
    badge: "Identity",
  },
  {
    name: "OpenAI Plugin",
    subtitle: "Service discovery",
    description: "Read the plugin manifest for service details and the OpenAPI link.",
    link: "/.well-known/ai-plugin.json",
    icon: "agent",
    badge: "Protocol",
  },
  {
    name: "Any HTTP agent",
    subtitle: "REST v1",
    description: "Any framework that can send an HTTPS request can call the v1 API directly.",
    link: "/for-agents",
    icon: "act",
    badge: "Protocol",
  },
];

const tools: Item[] = [
  {
    name: "GitHub Action",
    subtitle: "CI/CD Integration",
    description: "Not yet published. For now, submit a build hash from your workflow using REST.",
    link: "/docs",
    icon: "refresh",
    badge: "Planned",
  },
  {
    name: "LangChain",
    subtitle: "Tool adapter",
    description: "Call the records endpoint from a LangChain tool.",
    link: "/docs",
    icon: "chain",
    badge: "Tool",
  },
  {
    name: "CrewAI",
    subtitle: "Task adapter",
    description: "Submit a task result with a CrewAI tool that calls the REST API.",
    link: "/docs",
    icon: "fleet",
    badge: "Tool",
  },
  {
    name: "REST API",
    subtitle: "Direct HTTP",
    description: `Anchor one local hash or batch up to ${BATCH_RECORD_LIMIT} files.`,
    link: "/docs",
    icon: "terminal",
    badge: "Tool",
  },
];

const MAP_NODES = [...protocols.map((p) => ({ name: p.name, planned: !!p.planned })), { name: "REST API", planned: false }];

function useReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduce(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduce;
}

function ProtocolMap({ active, onPick }: { active: string; onPick: (name: string) => void }) {
  const reduce = useReducedMotion();
  const cx = 210, cy = 196;
  const SLOTS: [number, number][] = [[70, 46], [210, 46], [350, 46], [64, 150], [356, 150], [64, 250], [356, 250]];
  const nodes = MAP_NODES.map((n, i) => ({ ...n, x: SLOTS[i][0], y: SLOTS[i][1] }));
  const [slot, setSlot] = useState(418206511);
  useEffect(() => {
    if (reduce) return;
    const id = window.setInterval(() => setSlot((n) => n + 1), 2400);
    return () => window.clearInterval(id);
  }, [reduce]);
  return (
    <div className="dh-map" data-testid="panel-protocol-map">
      <div className="dh-map__head">
        <span className="zo-t">§ Routes to the ledger</span>
        <span className="pv-tag pv-tag--accent"><span className="zo-t">{active}</span></span>
      </div>
      <svg viewBox="0 0 420 430" className="dh-map__svg" role="img"
        aria-label="REST, MCP, commerce and wallet clients submit hashes that Kallido writes to Solana as signed memos.">
        {nodes.map((n) => (
          <path
            key={`l-${n.name}`}
            d={`M${n.x} ${n.y}L${cx} ${cy}`}
            className={`dh-map__ln${n.name === active ? " is-on pv-flow" : ""}${n.planned ? " is-planned" : ""}`}
          />
        ))}
        {!reduce && nodes.filter((n) => !n.planned).map((n, i) => {
          const on = n.name === active;
          const dur = on ? 1.2 : 2.4;
          return (
            <rect key={`p-${n.name}-${on}`} x={-3.5} y={-3.5} width="7" height="7" className={`dh-map__pkt${on ? " is-on" : ""}`} opacity="0">
              <animateMotion dur={`${dur}s`} begin={`${on ? 0 : i * 0.37}s`} repeatCount="indefinite" path={`M${n.x} ${n.y}L${cx} ${cy}`} keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines=".5 0 .3 1" />
              <animate attributeName="opacity" dur={`${dur}s`} begin={`${on ? 0 : i * 0.37}s`} repeatCount="indefinite" values="0;1;1;0" keyTimes="0;.12;.8;1" />
            </rect>
          );
        })}
        <g className={reduce ? "" : "dh-map__hubg"}>
          <rect x={cx - 52} y={cy - 26} width="104" height="52" className="dh-map__hub" />
          <text x={cx} y={cy - 5} textAnchor="middle" className="dh-map__t dh-map__t--on">memo</text>
          <text x={cx} y={cy + 11} textAnchor="middle" className="dh-map__t dh-map__t--on dh-map__t--dim">sha-256 · slot</text>
        </g>
        <path d={`M${cx} ${cy + 26}V${cy + 96}`} className="dh-map__ln is-on pv-flow" />
        {!reduce && (
          <rect x={-4} y={-4} width="8" height="8" className="dh-map__pkt is-on" opacity="0">
            <animateMotion dur="2.4s" begin="0s" repeatCount="indefinite" path={`M${cx} ${cy + 26}V${cy + 98}`} keyPoints="0;0;1;1" keyTimes="0;.45;.7;1" calcMode="linear" />
            <animate attributeName="opacity" dur="2.4s" begin="0s" repeatCount="indefinite" values="0;0;1;1;0" keyTimes="0;.44;.46;.68;.72" />
          </rect>
        )}
        <svg x={cx - 118} y={cy + 100} width="236" height="36" overflow="hidden">
          <g className={reduce ? "" : "dh-map__chainmove"}>
            {[0, 1, 2, 3, 4, 5].map((k) => (
              <g key={k}>
                <rect x={k * 50 + 0.6} y={0.6} width="34.8" height="34.8" className={k === 4 ? "dh-map__blk is-new" : k === 5 ? "dh-map__blk is-next" : "dh-map__blk"} />
                {k < 5 && <path d={`M${k * 50 + 36} 18h14`} className="dh-map__chain" />}
              </g>
            ))}
          </g>
        </svg>
        <text x={cx} y={cy + 160} textAnchor="middle" className="dh-map__t">solana · slot {slot.toLocaleString("en-US")}</text>
        <text x={cx} y={cy + 176} textAnchor="middle" className="dh-map__t dh-map__t--dim">one ledger · many clients</text>
        {nodes.map((n) => (
          <g
            key={n.name}
            className={`dh-map__node${n.name === active ? " is-on" : ""}${n.planned ? " is-planned" : ""}`}
            onMouseEnter={() => onPick(n.name)}
            onClick={() => onPick(n.name)}
          >
            <rect x={n.x - 51} y={n.y - 15} width="102" height="30" />
            <text x={n.x} y={n.y + 4} textAnchor="middle">{n.name}</text>
            {n.planned && <text x={n.x} y={n.y + 27} textAnchor="middle" className="dh-map__t dh-map__t--warn">planned</text>}
          </g>
        ))}
      </svg>
    </div>
  );
}

function ProtocolCard({ item, testId, active, onActivate }: { item: Item; testId: string; active?: boolean; onActivate?: () => void }) {
  const isExternal = item.link.startsWith("http");
  return (
    <article
      className={`dh-card${active ? " is-on" : ""}${item.planned ? " is-planned" : ""}`}
      data-testid={testId}
      onMouseEnter={onActivate}
      onFocus={onActivate}
    >
      <div className="dh-card__top">
        <span className="dh-card__ic"><PvIcon name={item.icon} /></span>
        <span className={item.planned ? "pv-tag pv-tag--warn" : item.badge === "Marketplace" ? "pv-tag pv-tag--accent" : "pv-tag"}>
          <span className="zo-t">{item.badge}</span>
        </span>
      </div>
      <h3 className="dh-card__name">{item.name}</h3>
      <p className="dh-card__sub">{item.subtitle}</p>
      <p className="dh-card__desc">{item.description}</p>
      <a
        href={item.link}
        target={isExternal ? "_blank" : undefined}
        rel={isExternal ? "noopener noreferrer" : undefined}
        className="dh-card__link"
        data-testid={`${testId}-link`}
      >
        <span className="dh-card__url">{item.link}</span>
        <span aria-hidden="true">{isExternal ? "↗" : "→"}</span>
      </a>
    </article>
  );
}

export default function AgentsPage() {
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const reduce = useReducedMotion();
  const { data: pricing } = useQuery<{ current_price_usd: number }>({
    queryKey: ["/v1/pricing"],
  });
  const price = pricing ? `$${pricing.current_price_usd}` : "current live rate";

  const { data: calibratedData } = useQuery<LeaderboardResponse>({
    queryKey: ["/v1/rankings", { calibrated: true, limit: 6, sort: "calibration" }],
    queryFn: () =>
      fetch("/v1/rankings?calibrated=true&limit=6&sort=calibration").then((r) => {
        if (!r.ok) throw new Error(`Could not load agent rankings. ${r.status}`);
        return r.json();
      }),
  });
  const calibratedAgents = calibratedData?.entries ?? [];

  const [lang, setLang] = useState<"python" | "typescript" | "curl">("curl");
  const [active, setActive] = useState("MCP");
  const [held, setHeld] = useState(false);
  const mapZoneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (held || reduce) return;
    const el = mapZoneRef.current;
    let visible = true;
    const io = el ? new IntersectionObserver(([e]) => { visible = e.isIntersecting; }) : null;
    if (el && io) io.observe(el);
    const id = window.setInterval(() => {
      if (!visible) return;
      setActive((cur) => {
        const i = MAP_NODES.findIndex((n) => n.name === cur);
        return MAP_NODES[(i + 1) % MAP_NODES.length].name;
      });
    }, 2400);
    return () => { window.clearInterval(id); io?.disconnect(); };
  }, [held, reduce]);

  const pick = (name: string) => { setHeld(true); setActive(name); };

  const handleConnect = () => {
    setIsLoginModalOpen(true);
  };

  useEffect(() => {
    document.title = "Developer hub · Kallido";
    const meta = document.querySelector('meta[name="description"]');
    if (meta) {
      meta.setAttribute("content", "Anchor an agent’s intent using REST or MCP. Check finality on Solana before acting, then link an outcome.");
    } else {
      const newMeta = document.createElement("meta");
      newMeta.name = "description";
      newMeta.content = "Anchor an agent’s intent using REST or MCP. Check finality on Solana before acting, then link an outcome.";
      document.head.appendChild(newMeta);
    }
  }, []);

  return (
    <div className="dh">
      <PublicSiteHeader onConnect={handleConnect} />

      <main id="main-content" className="dh-main">
        <section className="dh-hero">
          <div className="dh-wrap dh-hero__grid">
            <div className="dh-hero__copy">
              <h1 className="pv-display dh-hero__t">
                Add a record
                <br />
                <em>to your agent’s workflow.</em>
              </h1>
              <p className="pv-lede dh-hero__p" data-testid="agents-intro">
                Hash the plan locally and keep private reasoning on your device. Submit the fingerprint through REST or MCP, then wait for final status before acting.
              </p>
              <div className="dh-hero__notes">
                <p>
                  Working in a browser?{" "}
                  <a href="/anchor" className="dh-link">Anchor a file in the browser →</a>
                </p>
                <p>
                  For tool calls, connect to the <a href="/mcp" className="dh-link">MCP Server</a> or explore the options below.
                </p>
              </div>
            </div>
            <div className="dh-hero__code">
              <CodeBlock
                code={QUICKSTART_SNIPPETS[lang]}
                lang={lang}
                title={{ python: "anchor.py", typescript: "anchor.ts", curl: "anchor.sh" }[lang]}
                onCopy={() => trackEvent("quickstart.copy", { language: lang, location: "developers" })}
                tabs={
                  <div role="tablist" aria-label="Quick start language" style={{ display: "flex", height: "100%" }}>
                    {(["curl", "python", "typescript"] as const).map((l) => (
                      <button key={l} type="button" role="tab" aria-selected={lang === l} className="pv-code__tab" onClick={() => setLang(l)}>
                        {l}
                      </button>
                    ))}
                  </div>
                }
                footer={
                  <>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}><PvIcon name="check" style={{ width: 14, height: 14 }} /><span className="zo-t">Submit a local fingerprint</span></span>
                    <a href="/docs" className="pv-lk" style={{ color: "var(--pv-accent-text)" }}>API reference</a>
                  </>
                }
              />
            </div>
          </div>
        </section>

        <section id="protocols" className="dh-sec">
          <div className="dh-wrap">
            <div className="dh-head">
              <div>
                <div className="pv-eyebrow">01 / Protocols</div>
                <h2 className="pv-sec-title dh-mt">
                  Connection options
                </h2>
              </div>
              <p className="pv-lede dh-head__p">
                Choose a transport and a payment method. Planned integrations are marked below.
              </p>
            </div>
            <div className="dh-proto" ref={mapZoneRef}>
              <div className="dh-proto__map">
                <ProtocolMap active={active} onPick={pick} />
              </div>
              <div className="dh-grid dh-grid--2">
                {protocols.map((protocol, i) => (
                  <ProtocolCard
                    key={protocol.name}
                    item={protocol}
                    testId={`card-protocol-${i}`}
                    active={active === protocol.name}
                    onActivate={() => pick(protocol.name)}
                  />
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="dh-sec dh-sec--deep">
          <div className="dh-wrap">
            <div className="dh-head">
              <div>
                <div className="pv-eyebrow">02 / Tools</div>
                <h2 className="pv-sec-title dh-mt">
                  Developer tools
                </h2>
              </div>
              <p className="pv-lede dh-head__p">
                Both SDKs and the GitHub Action are not yet published. Use HTTP requests from your tools today.
              </p>
            </div>
            <div className="dh-grid dh-grid--4">
              {tools.map((tool, i) => (
                <ProtocolCard
                  key={tool.name}
                  item={tool}
                  testId={`card-tool-${i}`}
                  active={tool.name === "REST API" && active === "REST API"}
                  onActivate={tool.name === "REST API" ? () => pick("REST API") : undefined}
                />
              ))}
            </div>
          </div>
        </section>

        {calibratedAgents.length > 0 && (
          <section className="dh-sec">
            <div className="dh-wrap">
              <div className="dh-head">
                <div>
                  <div className="pv-eyebrow">03 / Calibration</div>
                  <h2 className="pv-sec-title dh-mt">
                    Calibrated agents
                  </h2>
                </div>
                <p className="pv-lede dh-head__p">
                  Compare agents’ stated confidence with their reported outcomes.
                </p>
              </div>

              <div className="dh-grid dh-grid--3">
                {calibratedAgents.map((agent) => {
                  const style = CALIBRATION_STYLES[agent.calibrationLabel] ?? { cls: "pv-tag", label: agent.calibrationLabel };
                  const shortWallet = `${agent.walletAddress.slice(0, 8)}…${agent.walletAddress.slice(-6)}`;
                  return (
                    <a
                      key={agent.walletAddress}
                      href={`/agent/${agent.walletAddress}/calibration`}
                      className="dh-agent"
                    >
                      <AgentMark wallet={agent.walletAddress} size={32} />
                      <span className="dh-agent__txt">
                        <span className="dh-agent__name">{agent.agentName || shortWallet}</span>
                        {agent.agentName && <span className="dh-agent__w">{shortWallet}</span>}
                      </span>
                      <span className={style.cls}><span className="zo-t">{style.label}</span></span>
                    </a>
                  );
                })}
              </div>

              <div className="dh-center">
                <a href="/rankings?calibrated=true&sort=calibration" className="pv-btn pv-btn--line">
                  <span className="zo-t">View all calibrated agents</span>
                  <span className="pv-arr">→</span>
                </a>
              </div>
            </div>
          </section>
        )}

        <section className="dh-cta">
          <div className="dh-wrap dh-cta__in">
            <div>
              <h2 className="pv-sec-title">
                First request
              </h2>
              <p className="pv-lede dh-cta__p">
                Start with 10 trial records. Then pay {price} per record.
              </p>
            </div>
            <div className="dh-cta__acts">
              <a href="/docs" className="pv-btn pv-btn--accent pv-btn--lg">
                <PvIcon name="terminal" />
                <span className="zo-t">Read the docs</span>
              </a>
              <a href="/docs" className="pv-btn pv-btn--line pv-btn--lg">
                <span className="zo-t">API reference</span>
                <span className="pv-arr">→</span>
              </a>
            </div>
          </div>
        </section>
      </main>

      <PublicSiteFooter />
      <WalletLoginModal
        open={isLoginModalOpen}
        onOpenChange={setIsLoginModalOpen}
        redirectTo="/agents"
      />
    </div>
  );
}
