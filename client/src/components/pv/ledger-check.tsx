import { useEffect, useRef, useState } from "react";
import { PvIcon } from "@/components/pv/icons";
import { checkOnLedger, type CheckState, type LedgerCheckResult } from "@/lib/ledgerCheck";
import { getChainConfig, type ChainConfig } from "@/lib/solanaWallet";

const STEP_MS = 420;
const icon = (state: CheckState) => (state === "ok" ? "check" : state === "bad" ? "close" : "clock");
const verdictText: Record<CheckState, string> = {
  ok: "Verified on Solana without Kallido",
  bad: "This record does not check out",
  unknown: "Partly verified — see the open step",
};

function hostOf(url: string) {
  try { return new URL(url).host; } catch { return url; }
}

/**
 * Re-checks a record by asking a Solana RPC node from the visitor's browser.
 * The Kallido API supplies only the public network settings.
 */
export function LedgerCheck({ signature, hash }: { signature: string; hash: string }) {
  const [chain, setChain] = useState<ChainConfig | null>(null);
  const [useOfficial, setUseOfficial] = useState(false);
  const [result, setResult] = useState<LedgerCheckResult | null>(null);
  const [shown, setShown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    getChainConfig().then(setChain).catch(() => setError("Network settings are unavailable."));
    return () => abort.current?.abort();
  }, []);

  useEffect(() => {
    if (!result || shown >= result.steps.length) return;
    const timer = setTimeout(() => setShown((n) => n + 1), STEP_MS);
    return () => clearTimeout(timer);
  }, [result, shown]);

  const nodes = chain ? [...new Set([chain.rpc_url, chain.official_rpc_url].filter((u): u is string => !!u))] : [];
  const rpcUrl = (useOfficial ? chain?.official_rpc_url : chain?.rpc_url) || chain?.rpc_url || "";

  async function run() {
    if (!chain || !rpcUrl) return;
    abort.current?.abort();
    abort.current = new AbortController();
    setBusy(true);
    setError(null);
    setResult(null);
    setShown(0);
    try {
      const outcome = await checkOnLedger(rpcUrl, signature, { hash, signer: chain.signer_address, memoProgram: chain.memo_program }, abort.current.signal);
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      setResult(outcome);
      setShown(reduced ? outcome.steps.length : 1);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError(`${hostOf(rpcUrl)} did not answer: ${(e as Error).message}. Try again or switch nodes.`);
    } finally {
      setBusy(false);
    }
  }

  const done = !!result && shown >= result.steps.length;

  return (
    <section className="rc-check rc-lc" data-testid="panel-ledger-check" aria-labelledby="rc-lc-title">
      <div className="rc-check__head">
        <PvIcon name="chain" />
        <h2 id="rc-lc-title" className="zo-t">Check it on Solana yourself</h2>
      </div>
      <p className="rc-check__p">
        Your browser asks a Solana node directly. Kallido is not in the loop, so this still works if we disappear.
      </p>
      <button type="button" className="pv-btn pv-btn--line pv-btn--block" onClick={run} disabled={!chain || busy} data-testid="button-ledger-check">
        <PvIcon name="verify" />
        <span className="zo-t">{busy ? "Asking the node…" : result ? "Run the check again" : "Run the check"}</span>
      </button>
      {nodes.length > 1 ? (
        <fieldset className="rc-lc__nodes">
          <legend className="rc-sr">Solana node to ask</legend>
          {nodes.map((url) => (
            <label key={url} className={`rc-lc__node${url === rpcUrl ? " is-on" : ""}`}>
              <input type="radio" name="rc-lc-node" className="rc-sr" checked={url === rpcUrl}
                onChange={() => setUseOfficial(url !== chain!.rpc_url)} />
              <span className="zo-t">{url === chain!.rpc_url ? "Kallido's node" : "Solana Foundation"}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <p className="rc-lc__host" data-testid="text-ledger-node">Asks {rpcUrl ? hostOf(rpcUrl) : "…"} · or run the curl on the Explorer page with any node</p>

      {error ? <p className="rc-check__res rc-check__res--bad" role="alert">{error}</p> : null}

      {result ? (
        <ol className="rc-lc__steps" aria-live="polite" data-testid="list-ledger-steps">
          {result.steps.slice(0, shown).map((step) => (
            <li key={step.id} className={`rc-lc__s rc-lc__s--${step.state}`} data-testid={`ledger-step-${step.id}`} data-state={step.state}>
              <span className="rc-lc__mark" aria-hidden="true"><PvIcon name={icon(step.state)} /></span>
              <span className="rc-lc__body">
                <span className="rc-lc__label">{step.label}</span>
                <span className="rc-lc__detail">{step.detail}</span>
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      {done ? (
        <div className={`rc-lc__verdict rc-lc__verdict--${result!.verdict}`} role="status" data-testid="text-ledger-verdict">
          <PvIcon name={icon(result!.verdict)} />
          <span className="zo-t">{verdictText[result!.verdict]}</span>
        </div>
      ) : null}
      {done && result!.memo ? <code className="rc-check__hash" data-testid="text-ledger-memo">{result!.memo}</code> : null}
    </section>
  );
}
