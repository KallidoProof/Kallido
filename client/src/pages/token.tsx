import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon } from "@/components/pv/icons";
import { Coin } from "@/components/pv/coin";
import { Mascot } from "@/components/pv/mascot";
import { useStory } from "@/components/pv/kit";
import "@/styles/token.css";

type Pricing = {
  price_usd?: number;
  kallido?: {
    available?: boolean;
    token?: string | null;
    decimals?: number;
    price_kallido?: string;
    kallido_usd_rate?: number | null;
    price_mode?: string;
    receiver_address?: string | null;
    token_program?: string | null;
    chain_id?: string;
  };
};

const MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const PAY_STEPS = [
  { icon: "wallet", t: "Connect", p: "Phantom, Solflare or Backpack." },
  { icon: "coins", t: "Get a quote", p: "The price in $KALLIDO for your records." },
  { icon: "verify", t: "Approve", p: "One transfer in your wallet." },
  { icon: "anchor", t: "Anchored", p: "The record goes on Solana." },
] as const;
const PAY_TIMES = [1300, 1300, 1300, 2800] as const;

function PaySteps() {
  const { ref, phase } = useStory<HTMLOListElement>(PAY_TIMES);
  return (
    <ol ref={ref} className="tk-steps">
      {PAY_STEPS.map((s, i) => (
        <li key={s.t} className={`tk-step${i === phase ? " is-on" : ""}${i < phase ? " is-past" : ""}`}>
          <span className="tk-step__ib"><PvIcon name={s.icon} /><span className="tk-step__n"><span className="zo-t">{i + 1}</span></span></span>
          <h3 className="tk-step__t">{s.t}</h3>
          <p className="tk-step__p">{s.p}</p>
        </li>
      ))}
    </ol>
  );
}

function Copy({ value }: { value: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className={`pv-code__copy${ok ? " is-ok" : ""}`}
      onClick={() => { void navigator.clipboard?.writeText(value); setOk(true); window.setTimeout(() => setOk(false), 1600); }}
      aria-label="Copy the mint address"
    >
      <PvIcon name={ok ? "verify" : "copy"} /><span className="zo-t">{ok ? "Copied" : "Copy"}</span>
    </button>
  );
}

export default function TokenPage() {
  const { data } = useQuery<Pricing>({ queryKey: ["/v1/pricing"], staleTime: 60_000, retry: false });
  const kallido = data?.kallido;
  const live = Boolean(kallido?.available && kallido?.token);
  const mainnet = kallido?.chain_id === MAINNET;
  const decimals = kallido?.decimals ?? 6;
  const perRecord = kallido?.price_kallido ? Number(kallido.price_kallido) / 10 ** decimals : null;
  const usd = data?.price_usd ?? 0.01;
  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 4 : 0 });

  const facts: [string, React.ReactNode][] = [
    ["Network", "Solana"],
    ["Standard", "SPL Token-2022"],
    ["Launch", "Fair launch on pump.fun"],
    ["Mint address", live ? <span className="tk-addr"><code>{kallido!.token}</code><Copy value={kallido!.token!} /></span> : <span className="tk-muted">Posted here on launch day</span>],
    ["Used for", `Paying for records (${usd.toLocaleString("en-US", { style: "currency", currency: "USD" })} each)`],
    ["Price source", "30-minute median from the pump.fun curve, then the PumpSwap pool"],
    ["One record today", perRecord !== null ? `${fmt(perRecord)} $KALLIDO` : "Shown after launch"],
  ];

  return (
    <div className="pp-page tk-page">
      <PublicSiteHeader paper />
      <main id="main-content" tabIndex={-1}>
        <section className="tk-hero">
          <div className="tk-wrap tk-hero__in">
            <div className="tk-hero__text">
              <div className="pv-eyebrow">$KALLIDO · Solana token</div>
              <h1 className="pv-display tk-hero__t">$KALLIDO pays<br /><em>for proof.</em></h1>
              <p className="pv-lede tk-hero__p">
                $KALLIDO is the Kallido token on Solana. Use it to pay for records instead of USDC or a card. A record still costs {usd.toLocaleString("en-US", { style: "currency", currency: "USD" })}; the amount of $KALLIDO follows the market.
              </p>
              <div className="tk-status" data-testid="token-status">
                <span className={`tk-status__dot${live ? " is-live" : ""}`} />
                <span className="zo-t">{live ? "Live · payments in $KALLIDO are on" : "Not live yet · launching on pump.fun"}</span>
              </div>
              <div className="tk-ctas">
                {live && mainnet ? (
                  <a className="pv-btn pv-btn--accent" href={`https://pump.fun/coin/${kallido!.token}`} target="_blank" rel="noreferrer">
                    <span className="zo-t">Open on pump.fun</span><span className="pv-arr">↗</span>
                  </a>
                ) : null}
                <a className={`pv-btn ${live && mainnet ? "pv-btn--line" : "pv-btn--accent"}`} href="/billing">
                  <span className="zo-t">Pay for records</span><span className="pv-arr">→</span>
                </a>
                {!live ? <a className="pv-btn pv-btn--line" href="#safety"><span className="zo-t">How to spot a fake</span></a> : null}
              </div>
            </div>
            <div className="tk-hero__art">
              <Coin />
              <Mascot className="tk-hero__cat" />
            </div>
          </div>
        </section>

        <section className="tk-sec">
          <div className="tk-wrap">
            <div className="pv-eyebrow">01 / What it does</div>
            <h2 className="pv-sec-title tk-mt">One token, <em>one job.</em></h2>
            <div className="tk-cells">
              {[
                { icon: "coins" as const, t: "Pay for records", p: "Choose $KALLIDO at checkout. The quote converts the record price at the market rate." },
                { icon: "verify" as const, t: "One official mint", p: "The only address that counts is the one on this page. Anything else is not ours." },
                { icon: "block" as const, t: "Settles on Solana", p: "A single SPL transfer to the Kallido treasury. The record is anchored after it lands." },
              ].map((c) => (
                <div key={c.t} className="tk-cell">
                  <span className="tk-cell__ib"><PvIcon name={c.icon} /></span>
                  <h3 className="tk-cell__t">{c.t}</h3>
                  <p className="tk-cell__p">{c.p}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="tk-sec tk-sec--deep">
          <div className="tk-wrap tk-two">
            <div>
              <div className="pv-eyebrow">02 / Facts</div>
              <h2 className="pv-sec-title tk-mt">Check before <em>you buy.</em></h2>
              <p className="pv-lede tk-mt-s">These values come from the live server configuration, not from a screenshot.</p>
            </div>
            <dl className="tk-facts" data-testid="token-facts">
              {facts.map(([k, v]) => (
                <div key={k} className="tk-facts__r">
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="tk-sec">
          <div className="tk-wrap">
            <div className="pv-eyebrow">03 / Paying with $KALLIDO</div>
            <h2 className="pv-sec-title tk-mt">Four steps, <em>one signature.</em></h2>
            <PaySteps />
          </div>
        </section>

        <section id="safety" className="tk-sec tk-sec--deep">
          <div className="tk-wrap">
            <div className="tk-warn">
              <span className="tk-warn__ib"><PvIcon name="incident" /></span>
              <div>
                <h2 className="tk-warn__t">Anyone can create a token called KALLIDO.</h2>
                <p>Before you buy, compare the mint address with the one on this page. We never send direct messages, never ask for a seed phrase and never run giveaways.</p>
                <p className="tk-muted">$KALLIDO is a utility token for paying for records. We make no promises about its price.</p>
              </div>
            </div>
          </div>
        </section>
      </main>
      <PublicSiteFooter />
    </div>
  );
}
