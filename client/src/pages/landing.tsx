import { useCopy } from "@/hooks/use-copy";
import { saveBlob } from "@/lib/download";
import { useFileDrop } from "@/hooks/use-file-drop";
import { apiErrorCode, apiErrorMessage } from "@/lib/api-error";
import { homeFaq } from "@/lib/home-faq";
import { BATCH_RECORD_LIMIT } from "../../../server/limits";
import { useEffect, useState, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { hashFile } from "@/lib/hashUtils";

import { Copy, Loader2, File, Network } from "lucide-react";
import { WalletLoginModal } from "@/components/wallet-login-modal";
import { RecordLookupForm } from "@/components/record-lookup-form";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon, PvMark } from "@/components/pv/icons";
import { LedgerRecorder } from "@/components/pv/recorder";
import { SequenceDiagram } from "@/components/pv/sequence";
import { LoopRun } from "@/components/pv/loop-run";
import { DecideProveActSteps } from "@/components/pv/dpa-steps";
import { CodeBlock } from "@/components/pv/code";
import { QUICKSTART_SNIPPETS } from "@/lib/quickstart-snippets";
import "@/styles/landing.css";
import { ensureConversionVisitor, trackAgentCta, useAgentCtaExposure } from "@/lib/conversionTracking";
import { trackEvent } from "@/lib/analytics";
import { clearStoredTrialKey, markTrialKeyHandled, readStoredTrialKey, storeTrialKey } from "@/lib/trial-key-storage";
import { getSafeRedirectTo } from "@/lib/safe-redirect";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";


type RecordResult = {
  record_id?: string | number;
  record_url?: string;
  chain?: { tx?: string; explorer_url?: string };
  trial?: { left?: number };
};

function getRecordVerificationUrl(result: RecordResult): string | null {
  if (typeof result.record_url === "string" && result.record_url.trim()) {
    return result.record_url;
  }

  if (result.record_id !== undefined && result.record_id !== null) {
    return `/record/${encodeURIComponent(String(result.record_id))}`;
  }

  return null;
}

function QuickStartCode({ onGetKey }: { onGetKey: () => void }) {
  const [lang, setLang] = useState<"python" | "typescript" | "curl">("python");
  const code = QUICKSTART_SNIPPETS[lang];

  return (
    <div>
      <CodeBlock
        code={code}
        lang={lang}
        title={{ python: "anchor.py", typescript: "anchor.ts", curl: "anchor.sh" }[lang]}
        copyTestId="button-quickstart-copy"
        onCopy={() => trackEvent("quickstart.copy", { language: lang })}
        tabs={
          <div role="tablist" style={{ display: "flex", height: "100%" }}>
            {(["python", "typescript", "curl"] as const).map((l) => (
              <button
                key={l}
                type="button"
                role="tab"
                aria-selected={lang === l}
                className="pv-code__tab"
                onClick={() => {
                  setLang(l);
                  trackEvent("quickstart.language", { language: l });
                }}
              >
                {l}
              </button>
            ))}
          </div>
        }
        footer={
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}><PvIcon name="check" style={{ width: 14, height: 14 }} /><span className="zo-t">Submit a local hash</span></span>
            <button type="button" onClick={onGetKey} className="pv-lk" style={{ color: "var(--pv-accent-text)" }}>Get a trial key →</button>
          </>
        }
      />
    </div>
  );
}
/** Smooth-scrolls to a section, then snaps once more if content above changed height during the scroll. */
function scrollToSection(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
  let done = false;
  const settle = () => {
    if (done) return;
    done = true;
    if (Math.abs(el.getBoundingClientRect().top) > 2) el.scrollIntoView({ block: "start" });
  };
  // The visitor took over: leave the page where they want it.
  const release = () => { done = true; };
  for (const type of ["wheel", "touchstart", "keydown"]) window.addEventListener(type, release, { once: true, passive: true });
  window.addEventListener("scrollend", settle, { once: true });
  window.setTimeout(settle, 3000);
}

function timeAgo(iso: string): string {
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export default function Landing() {
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [loginRedirectTo, setLoginRedirectTo] = useState(() => {
    const requestedPath = new URLSearchParams(window.location.search).get("returnTo") || undefined;
    return getSafeRedirectTo(requestedPath);
  });
  const { data: pricing } = useQuery<{
    current_price_usd: number;
    total_records: number;
  }>({
    queryKey: ["/v1/pricing"],
  });
  const price = pricing ? `$${pricing.current_price_usd}` : "the live rate";

  const [agentName, setAgentName] = useState("");
  const [trialState, setTrial] = useState(readStoredTrialKey);
  const trialKey = trialState?.key;
  const trialAgentName = trialState?.agent;
  const trialKeyHandled = trialState?.saved;
  const { copied, copy, resetCopy } = useCopy();
  const [trialError, setTrialError] = useState<string | null>(null);
  const trialErrorRef = useRef<HTMLParagraphElement>(null);
  const heroTrialCtaRef = useAgentCtaExposure<HTMLAnchorElement>("landing", "hero_free_trial");
  const heroScenariosRef = useAgentCtaExposure<HTMLDivElement>("landing", "hero_scenarios");
  const trialRegisterCtaRef = useAgentCtaExposure<HTMLButtonElement>("landing", "trial_register");
  const scrollToFreeTrial = () => {
    requestAnimationFrame(() => scrollToSection("free-trial"));
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    const requestedPath = url.searchParams.get("returnTo");
    if (requestedPath && getSafeRedirectTo(requestedPath) === "/dashboard" && requestedPath !== "/dashboard") {
      url.searchParams.delete("returnTo");
      window.history.replaceState(null, "", url);
    }
    const sectionId = window.location.hash.slice(1);
    if (/^[a-z][a-z0-9-]*$/i.test(sectionId)) {
      requestAnimationFrame(() => scrollToSection(sectionId));
    }
  }, []);

  useEffect(() => {
    if (!trialKey || trialKeyHandled) return;
    const guard = new AbortController();
    window.addEventListener("beforeunload", (event) => {
      event.preventDefault();
      event.returnValue = " ";
    }, { signal: guard.signal });
    return () => guard.abort();
  }, [trialKey, trialKeyHandled]);

  useEffect(() => {
    if (trialError) trialErrorRef.current?.focus();
  }, [trialError]);

  const registerMutation = useMutation({
    mutationFn: async (name: string) => {
      await ensureConversionVisitor();
      const res = await fetch("/v1/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent_name: name }),
      }).catch(() => {
        throw new Error("Could not reach Kallido. Check your connection before retrying.");
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && apiErrorCode(data) === "agent_name_taken") {
          throw new Error("This name is in use. Enter a different agent name.");
        }
        if (res.status === 429) {
          throw new Error("Registration limit reached. Wait a few minutes before retrying.");
        }
        throw new Error("Could not register this agent. Try again later.");
      }
      if (typeof data.api_key !== "string" || !data.api_key.startsWith("kd_")) {
        throw new Error("No usable key was returned. Retry registration.");
      }
      return data;
    },
    onSuccess: (data, name) => {
      setTrial({ key: data.api_key, agent: name, saved: false });
      storeTrialKey(data.api_key, name);
      setTrialError(null);
      trackEvent("trial.created", { location: "landing" });
    },
    onError: (err: Error) => {
      setTrialError(err.message);
      trackEvent("trial.failed", { location: "landing" });
    },
  });

  const submitTrialRegistration = () => {
    const name = agentName.trim();
    if (name.length < 2 || registerMutation.isPending) return;
    setTrialError(null);
    trackAgentCta("cta_clicked", "landing", "trial_register");
    trackEvent("trial.start", { location: "landing" });
    registerMutation.mutate(name);
  };

  function markSaved() {
    markTrialKeyHandled();
    setTrial(current => current && { ...current, saved: true });
  }

  const handleCopyKey = async () => {
    if (!trialKey) return;
    if (await copy(trialKey)) {
      markSaved();
      trackEvent("trial.copy", { location: "landing" });
    } else {
      setTrialError("Clipboard unavailable. Download the key or select and copy it.");
    }
  };

  const handleDownloadKey = () => {
    if (!trialKey) return;
    const blob = new Blob([`${trialKey}\n`], { type: "text/plain;charset=utf-8" });
    saveBlob(blob, (trialAgentName || "kallido") + "-api-key.txt");
    markSaved();
    trackEvent("trial.download", { location: "landing" });
  };

  const handleClearTrialKey = () => {
    clearStoredTrialKey();
    resetCopy();
    setTrial(null);
    fileGeneration.current++;
    setIsHashing(false);
    setRecordFile(null);
    setRecordHash("");
    setRecordResult(null);
    setRecordError(null);
  };

  const handleConnect = (redirectTo = "/dashboard") => {
    trackEvent("wallet.open", { location: "landing" });
    setLoginRedirectTo(redirectTo);
    setIsLoginModalOpen(true);
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [recordFile, setRecordFile] = useState<File | null>(null);
  const [recordHash, setRecordHash] = useState<string>("");
  const [isHashing, setIsHashing] = useState(false);
  const fileGeneration = useRef(0);
  const [recordResult, setRecordResult] = useState<RecordResult | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);
  const [caseVerified, setCaseVerified] = useState(false);

  const handleFileSelect = async (file: File) => {
    const generation = ++fileGeneration.current;
    setRecordFile(file);
    setRecordHash("");
    setRecordResult(null);
    setRecordError(null);
    setIsHashing(true);
    try {
      const digest = await hashFile(file);
      if (generation === fileGeneration.current) setRecordHash(digest);
    } catch {
      if (generation === fileGeneration.current) setRecordError("Unable to read this file. Select it again.");
    } finally {
      if (generation === fileGeneration.current) setIsHashing(false);
    }
  };
  const { isDragging, dropHandlers } = useFileDrop(handleFileSelect);

  const submitRecordMutation = useMutation({
    mutationFn: async ({ hash, name }: { hash: string; name: string }) => {
      const res = await fetch("/v1/records", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${trialKey}`,
        },
        body: JSON.stringify({ hash: hash, name }),
      });
      const data = await res.json() as RecordResult;
      if (!res.ok) throw new Error(apiErrorMessage(data) || "Could not submit the hash. Try again.");
      if (!getRecordVerificationUrl(data)) {
        throw new Error("No record link was returned. Look up the hash before retrying.");
      }
      return data;
    },
    onSuccess: (data) => {
      setRecordResult(data);
      setRecordError(null);
      trackEvent("record.submitted", {
        location: "landing",
        blockchain_anchored: Boolean(data.chain?.tx),
      });
    },
    onError: (err: Error) => {
      setRecordError(err.message);
      trackEvent("record.failed", { location: "landing" });
    },
  });

  const recordVerificationUrl = recordResult ? getRecordVerificationUrl(recordResult) : null;

  const [tapeEvent, setTapeEvent] = useState({ id: 0, type: "Recorded", detail: "Plan d-101 written to Solana in slot 1", flash: false });
  // Latest public records, when there are any; otherwise the recorder's simulation feeds the tape.
  const { data: liveFeed } = useQuery<{ items: { record_id: string; name: string; anchored_at?: string | null; chain: { tx: string | null } }[]; summaries: Record<string, { slot: number | null }> }>({
    queryKey: ["/v1/explorer/records?status=final&limit=8"],
    staleTime: 60_000,
    retry: false,
  });
  const liveItems = (liveFeed?.items ?? []).filter((item) => item.chain.tx);
  const live = liveItems.length > 0;
  const [liveIndex, setLiveIndex] = useState(0);
  useEffect(() => {
    if (!live) return;
    const id = window.setInterval(() => setLiveIndex((n) => n + 1), 4200);
    return () => window.clearInterval(id);
  }, [live]);
  const liveItem = live ? liveItems[liveIndex % liveItems.length] : null;
  const onTape = (type: string, detail: string) => {
    if (!live) setTapeEvent((prev) => ({ id: prev.id + 1, type, detail, flash: true }));
  };

  return (
    <div className="pv-page min-w-0 max-w-full overflow-x-clip">
      <PublicSiteHeader
        howItWorksHref="#how-it-works"
        onConnect={() => handleConnect()}
      />
      <main id="main-content" className="min-w-0 max-w-full overflow-x-clip">
      <section className="lp-hero">
        <div className="lp-hero__in">
          <div className="lp-hero__text">
            <h1 className="pv-display lp-hero__title">
              Record the reason <em>before the action.</em>
            </h1>
            <p className="pv-lede lp-hero__lede" data-testid="home-intro">
              Before your agent sends funds or ships a release, anchor a fingerprint of its plan on Solana. Later, anyone with the plan can check it against the ledger and compare it with the result. <b>Try 10 records without a wallet.</b>
            </p>
            <div ref={heroScenariosRef} className="lp-scen">
              {[
                ["01", "Approve a payment", "scenario_payment"],
                ["02", "Deploy a release", "scenario_devops"],
                ["03", "Sign a contract", "scenario_legal"],
                ["04", "Delegate a task", "scenario_multi_agent"],
              ].map(([number, label, cta]) => (
                <a
                  key={cta}
                  href="#free-trial"
                  className="lp-scen__item"
                  onClick={() => {
                    trackAgentCta("cta_clicked", "landing", cta as "scenario_payment" | "scenario_devops" | "scenario_legal" | "scenario_multi_agent");
                    trackEvent("risk.scenario", { scenario: cta.replace("scenario_", "") });
                    scrollToFreeTrial();
                  }}
                >
                  <b className="zo-t">{number}</b><span className="zo-t">{label}</span>
                </a>
              ))}
            </div>
            <div className="lp-hero__ctas">
              <a
                href="#free-trial"
                ref={heroTrialCtaRef}
                className="pv-btn pv-btn--accent"
                data-testid="home-start-trial"
                onClick={() => {
                  trackAgentCta("cta_clicked", "landing", "hero_free_trial");
                  trackEvent("trial.open", { location: "hero" });
                  scrollToFreeTrial();
                }}
              >
                <span className="zo-t">Start free</span><span className="pv-arr">→</span>
              </a>
              <a
                href="#verify-record"
                className="pv-btn pv-btn--line"
                data-testid="button-verify-record-hero"
                onClick={() => trackEvent("record.lookup", { location: "hero" })}
              >
                <span className="zo-t">Check a record</span><span className="pv-arr">→</span>
              </a>
            </div>
          </div>
          <figure className="lp-hero__figure">
            <LedgerRecorder onTape={onTape} />
          </figure>
        </div>
        <div className={`pv-tape lp-hero__tape${live ? " is-live" : ""}`} role="status" aria-live="off">
          <span className="pv-tape__lbl"><span className="pv-led" /><span className="zo-t">{live ? "Latest on Solana" : "How a record flows"}</span></span>
          {liveItem ? (
            <a className="pv-tape__ev is-flash pv-tape__ev--live" key={"live-" + liveIndex} href={`/record/${liveItem.record_id}`} data-testid="home-tape-live">
              <i className="is-ok"><span className="zo-t">Final</span></i>
              <b className="pv-tape__name">{liveItem.name}</b>
              <span className="pv-tape__meta">
                {[
                  liveItem.anchored_at ? `recorded ${timeAgo(liveItem.anchored_at)}` : null,
                  liveFeed?.summaries[liveItem.record_id]?.slot != null ? `slot ${liveFeed.summaries[liveItem.record_id].slot!.toLocaleString("en-US")}` : null,
                  `tx ${liveItem.chain.tx!.slice(0, 4)}…${liveItem.chain.tx!.slice(-4)}`,
                ].filter(Boolean).join("  ·  ")}
              </span>
              <span className="pv-tape__go zo-t">Open record →</span>
            </a>
          ) : (
            <span className={`pv-tape__ev${tapeEvent.flash ? " is-flash" : ""}`} key={tapeEvent.id}>
              <i className={tapeEvent.type === "Flagged" ? "is-bad" : tapeEvent.type === "Checked" ? "is-ok" : ""}><span className="zo-t">{tapeEvent.type}</span></i>
              <span className="pv-tape__meta">{tapeEvent.detail}</span>
              <span className="pv-tape__sim zo-t">Example data</span>
            </span>
          )}
        </div>
      </section>

      <section id="rationale" className="lp-sec">
        <div className="lp-wrap">
          <div className="lp-two">
            <div>
              <div className="pv-eyebrow">01 / Decision records</div>
              <h2 className="pv-sec-title lp-mt">What did the agent <em>intend</em> to do?</h2>
            </div>
            <div className="lp-thesis__text">
              <p className="pv-lede">A payment receipt shows where the money went. It leaves out the rule that allowed the transfer.</p>
              <p className="pv-lede" style={{ color: "var(--pv-ink-mid)" }}>Write down the rule and the proposed payment together. Anchor their hash before sending funds so a reviewer can check the original terms.</p>
              <a href="/standard" className="pv-lk">Read the specification</a>
            </div>
          </div>
          <div className="lp-chain" aria-label="Observe, intend, anchor, act, record">
            {["Observe", "Intend", "Anchor", "Act", "Record"].map((step, i) => (
              <span key={`${step}-${i}`} className={`lp-chain__step${step === "Anchor" ? " is-prove" : ""}`}>
                <span className="lp-chain__box"><PvIcon name={(["observe", "decision", "anchor", "act", "outcome"] as const)[i]} /></span>
                <span className="zo-t">{step}</span>
              </span>
            ))}
          </div>
        </div>
      </section>

      <section id="why-now" className="lp-sec lp-sec--deep">
        <div className="lp-wrap lp-why">
          <div>
            <div className="pv-eyebrow">02 / Timing</div>
            <h2 className="pv-sec-title lp-mt">A later entry has <em>a later date.</em></h2>
            <p className="pv-lede lp-mt-s">To show which terms were in place when your agent acted, give the reviewer an earlier ledger entry.</p>
            <div className="lp-row-btns">
              <a
                href="#free-trial"
                className="pv-btn pv-btn--accent"
                data-testid="button-why-now-first-record"
                onClick={() => {
                  trackAgentCta("cta_clicked", "landing", "why_now_first_record");
                  trackEvent("trial.open", { location: "why_now" });
                  scrollToFreeTrial();
                }}
              >
                <span className="zo-t">Anchor a first record</span><span className="pv-arr">→</span>
              </a>
              <a href="/standard" className="pv-btn pv-btn--line"><span className="zo-t">Read the timing rule</span></a>
            </div>
          </div>
          <ol className="lp-args">
            {[
              { number: "01", title: "Start with one decision.", body: `Try 10 records for free. After that, the price is ${price} per record. Pick a decision you expect someone to review.` },
              { number: "02", title: "Keep the original terms.", body: "An entry made after a dispute can document your account of events. Only an earlier anchor can establish that those terms already existed." },
              { number: "03", title: "Build a history.", body: "Link results as they arrive. Over time, reviewers can follow individual decisions or look for patterns across them." },
            ].map((argument) => (
              <li key={argument.number} className="lp-arg">
                <span className="lp-arg__n" aria-hidden="true">{argument.number}</span>
                <div>
                  <h3 className="lp-arg__title">{argument.title}</h3>
                  <p className="lp-arg__body">{argument.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="loop" className="lp-sec">
        <div className="lp-wrap">
          <div className="lp-head-row">
            <div>
              <div className="pv-eyebrow">03 / The sequence</div>
              <h2 className="pv-sec-title lp-mt">Choose what <em>to disclose.</em></h2>
            </div>
            <p className="pv-lede lp-head-row__p">Write a short rationale you can share. Keep the model’s private reasoning out of the record.</p>
          </div>
          <LoopRun />
        </div>
      </section>

      <section className="lp-sec lp-sec--deep">
        <div className="lp-wrap">
          <div className="pv-eyebrow">04 / Specification and service</div>
          <div className="lp-pattern">
            <div className="lp-pattern__col">
              <h2 className="lp-pattern__title">Kallido Specification</h2>
              <p className="pv-lede">The timing rule applies across ledgers. A reviewer needs an independent way to establish that the intent came first.</p>
            </div>
            <svg className="lp-pattern__arrow" viewBox="0 0 64 24" aria-hidden="true"><path d="M2 12h52" stroke="currentColor" strokeWidth="1.5" /><path d="M52 6l10 6-10 6z" fill="currentColor" /></svg>
            <div className="lp-pattern__col">
              <h2 className="lp-pattern__title" style={{ color: "var(--pv-accent-text)" }}>Kallido</h2>
              <p className="pv-lede">The service writes hashes to Solana and returns a record ID. Use it to check the transaction and its status.</p>
              <a href="/docs" className="pv-lk lp-mt-s">Explore the service</a>
            </div>
          </div>
          <div className="lp-case">
            <div className="lp-case__head">
              <span className="zo-t">§ Decision Record · demo</span>
              <span className="lp-case__ok"><PvIcon name="check" /><span className="zo-t">Final · demo</span></span>
            </div>
            <div className="lp-case__body">
              <div>
                <span className="pv-mono-caps" style={{ color: "var(--pv-ink-mid)" }}>Sample entry</span>
                <h3 className="lp-case__title">Release a supplier payment</h3>
                <p className="lp-case__quote">Match the payment to its approval.</p>
              </div>
              <div>
                <div className="pv-kv">
                  <div className="k">Stated rationale</div><div className="v">Order and invoice match</div>
                  <div className="k">Intent anchored</div><div className="v m">09:00 UTC · demo</div>
                  <div className="k">Actor</div><div className="v">payments-agent-demo</div>
                  <div className="k">Outcome linked</div><div className="v">Transfer sent at 09:05 UTC</div>
                </div>
                <button type="button" className="pv-lk lp-mt-s" onClick={() => setCaseVerified(!caseVerified)}>
                  {caseVerified ? "Hide record details" : "Inspect record details"}
                </button>
                {caseVerified && (
                  <div className="lp-case__verified"><PvIcon name="verify" /><span>Compare the original file hash with the ledger entry.</span></div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="choose-path" className="lp-sec">
        <div className="lp-wrap">
          <div className="pv-eyebrow">05 / Get started</div>
          <h2 className="pv-sec-title lp-mt">Create a record <em>or check one.</em></h2>
          <p className="pv-lede lp-mt-s" style={{ maxWidth: "60ch" }}>Start a trial for your agent, or look up an entry someone shared with you.</p>
          <div className="lp-ways">
            <div className="lp-way lp-way--hi">
              <span className="lp-way__k">01 / Agent operator</span>
              <h3 className="lp-way__title">Create</h3>
              <p className="pv-lede">Register a project name and use the key to submit a local hash.</p>
              <a
                href="#free-trial"
                className="pv-btn pv-btn--accent lp-mt"
                onClick={() => trackEvent("trial.open", { location: "choice" })}
              >
                <span className="zo-t">Get a trial key</span><span className="pv-arr">→</span>
              </a>
            </div>
            <div id="verify-record" className="lp-way">
              <span className="lp-way__k">02 / Reviewer</span>
              <h3 className="lp-way__title">Check</h3>
              <p className="pv-lede">Enter the record ID or paste its public link to see the current status.</p>
              <RecordLookupForm />
            </div>
          </div>
        </div>
      </section>

      <section id="free-trial" className="lp-sec lp-trial">
        <div className="lp-wrap">
          <div className="lp-trial__card">
            <span className="pv-chip"><PvIcon name="key" className="lp-chip-ic" /><span className="zo-t">Trial access</span></span>
            <h2 className="pv-sec-title lp-mt">10 free records. <em>Start with a name.</em></h2>
            <p className="pv-lede lp-mt-s">
              Choose a name to receive a <code className="lp-code">kd_</code> API key. You can start without a wallet or card.
            </p>

            {!trialKey ? (
              <div className="lp-trial__form">
                <div className="lp-field">
                  <input
                    className="lp-input"
                    placeholder="e.g. trading-agent-demo"
                    value={agentName}
                    onChange={(e) => {
                      setAgentName(e.target.value);
                      setTrialError(null);
                    }}
                    aria-label="Agent name"
                    aria-invalid={!!trialError}
                    aria-describedby={trialError ? "trial-register-error" : undefined}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") submitTrialRegistration();
                    }}
                    data-testid="trial-agent-name"
                  />
                  <button
                    ref={trialRegisterCtaRef}
                    data-testid="trial-create-key"
                    type="button"
                    className="pv-btn pv-btn--accent"
                    onClick={submitTrialRegistration}
                    disabled={agentName.trim().length < 2 || registerMutation.isPending}
                  >
                    {registerMutation.isPending ? (
                      <><Loader2 className="h-4 w-4 animate-spin" /><span className="zo-t">Registering...</span></>
                    ) : (
                      <><span className="zo-t">Create key</span><span className="pv-arr">→</span></>
                    )}
                  </button>
                </div>
                {trialError && (
                  <p
                    id="trial-register-error"
                    ref={trialErrorRef}
                    role="alert"
                    tabIndex={-1}
                    className="lp-error"
                    data-testid="trial-registration-error"
                  >
                    {trialError}
                  </p>
                )}
                <div className="lp-tags">
                  {["10 trial records", "Wallet optional", "No card required", "Link a wallet later"].map((label) => (
                    <span key={label} className="pv-tag pv-tag--q"><span className="zo-t">{label}</span></span>
                  ))}
                </div>
              </div>
            ) : (
              <div className="lp-trial__form">
                <div className="lp-keybox">
                  <span className="lp-keybox__key" data-testid="trial-issued-key">{trialKey}</span>
                  <button type="button" className="pv-sq" onClick={handleCopyKey} aria-label="Copy API key">
                    <PvIcon name={copied ? "check" : "copy"} />
                  </button>
                </div>
                {!trialKeyHandled && (
                  <p className="lp-warn" role="status">
                    Copy or download your key before closing this tab. Kallido cannot recover it for you.
                  </p>
                )}
                <div className="lp-row-btns lp-mt-s">
                  <button type="button" className="pv-btn pv-btn--line pv-btn--sm" onClick={handleDownloadKey}><PvIcon name="download" /><span className="zo-t">Download key</span></button>
                  <button type="button" className="pv-btn pv-btn--ghost pv-btn--sm" onClick={handleClearTrialKey}><span className="zo-t">Hide saved key</span></button>
                </div>
                <p className="pv-lede lp-mt">
                  Trial key for <strong>{trialAgentName}</strong>. Choose a file to test it.
                </p>

                {!recordResult ? (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="hidden"
                      data-testid="input-record-file"
                      onChange={event => {
                        const file = event.target.files?.item(0);
                        if (file) handleFileSelect(file);
                        event.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      data-testid="dropzone-record"
                      className={`lp-drop w-full${isDragging ? " is-drag" : ""}`}
                      aria-label={recordFile ? `Replace the selected file ${recordFile.name}` : "Select a file to anchor"}
                      {...dropHandlers}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {!recordFile ? (
                        <>
                          <PvIcon name="decision" className="lp-drop__ic" />
                          <span className="lp-drop__t">Choose a plan, report, log, or build file</span>
                          <span className="lp-drop__s">Your browser sends the file name and SHA-256 hash. The contents stay here.</span>
                        </>
                      ) : (
                        <span className="lp-drop__file">
                          <PvIcon name="hash" />
                          <span>
                            <span className="lp-drop__t">{recordFile.name}</span>
                            {isHashing ? (
                              <span className="lp-drop__s"><Loader2 className="inline h-3 w-3 animate-spin" /> Hashing locally…</span>
                            ) : (
                              <span className="lp-drop__s lp-mono">{recordHash.slice(0, 20)}…</span>
                            )}
                          </span>
                        </span>
                      )}
                    </button>

                    {recordFile && recordHash && !isHashing && (
                      <button
                        type="button"
                        className="pv-btn pv-btn--accent pv-btn--block lp-mt-s"
                        onClick={() => {
                          trackEvent("record.submit", { location: "landing" });
                          submitRecordMutation.mutate({ hash: recordHash, name: recordFile.name });
                        }}
                        disabled={submitRecordMutation.isPending}
                        data-testid="button-anchor-record"
                      >
                        {submitRecordMutation.isPending ? (
                          <><Loader2 className="h-4 w-4 animate-spin" /><span className="zo-t">Submitting hash…</span></>
                        ) : (
                          <><PvIcon name="anchor" /><span className="zo-t">Anchor this file</span></>
                        )}
                      </button>
                    )}

                    {recordError && (
                      <p className="lp-error" data-testid="text-record-error">{recordError}</p>
                    )}
                  </>
                ) : (
                  <>
                    <div className="lp-result" data-testid="card-record-result">
                      <div className="lp-result__head"><PvIcon name="verify" /><span className="zo-t">Record ready for review</span></div>
                      <div className="pv-kv lp-mt-s">
                        <div className="k">File</div><div className="v">{recordFile?.name}</div>
                        <div className="k">SHA-256</div><div className="v m">{recordHash.slice(0, 24)}…</div>
                        {recordResult.record_id ? (<><div className="k">Record ID</div><div className="v m">{recordResult.record_id}</div></>) : null}
                        {recordResult.chain?.tx ? (<><div className="k">Tx</div><div className="v m">{recordResult.chain.tx.slice(0, 20)}…</div></>) : null}
                      </div>
                      <div className="lp-row-btns lp-mt-s">
                        {recordVerificationUrl && (
                          <a href={recordVerificationUrl} target="_blank" rel="noopener noreferrer" className="pv-btn pv-btn--line pv-btn--sm" data-testid="button-view-record">
                            <PvIcon name="external" /><span className="zo-t">Open record</span>
                          </a>
                        )}
                        <button
                          type="button"
                          className="pv-btn pv-btn--line pv-btn--sm"
                          onClick={() => {
                            if (!recordVerificationUrl) return;
                            navigator.clipboard.writeText(new URL(recordVerificationUrl, window.location.origin).toString());
                          }}
                          data-testid="button-copy-record-url"
                        >
                          <PvIcon name="copy" /><span className="zo-t">Copy link</span>
                        </button>
                        <button
                          type="button"
                          className="pv-btn pv-btn--ghost pv-btn--sm"
                          onClick={() => { fileGeneration.current++; setIsHashing(false); setRecordFile(null); setRecordHash(""); setRecordResult(null); setRecordError(null); }}
                          data-testid="button-record-another"
                        >
                          <span className="zo-t">Anchor another</span>
                        </button>
                        {recordResult.trial?.left !== undefined && (
                          <span className="pv-tag pv-tag--ok" style={{ marginLeft: "auto" }}>
                            <span className="zo-t">{recordResult.trial.left} record{recordResult.trial.left !== 1 ? "s" : ""} remaining</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="lp-next">
                      <span className="pv-mono-caps" style={{ color: "var(--pv-ink-mid)" }}>Connect your agent</span>
                      <div className="lp-next__row">
                        <PvIcon name="terminal" />
                        <div>
                          <p className="lp-next__t">Submit a hash from your code</p>
                          <p className="lp-next__s">
                            Send the SHA-256 hash to <code className="lp-code">/v1/records</code> with your <code className="lp-code">kd_</code> key. Check for final status before acting.
                          </p>
                        </div>
                      </div>
                      <div className="lp-row-btns lp-mt-s">
                        <a href="/docs" className="pv-btn pv-btn--accent pv-btn--sm" data-testid="trial-fleet-guide"><span className="zo-t">Agent guide</span><span className="pv-arr">→</span></a>
                        <button type="button" className="pv-btn pv-btn--line pv-btn--sm" onClick={() => handleConnect()}><PvIcon name="wallet" /><span className="zo-t">Connect wallet</span></button>
                      </div>
                    </div>
                  </>
                )}

                {!recordResult && (
                  <div className="lp-row-btns lp-mt">
                    <a href="/docs" className="pv-btn pv-btn--line pv-btn--sm"><span className="zo-t">Agent guide</span><span className="pv-arr">→</span></a>
                    <button type="button" className="pv-btn pv-btn--ghost pv-btn--sm" onClick={() => handleConnect()}><PvIcon name="wallet" /><span className="zo-t">Connect wallet</span></button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
      <section className="lp-sec">
        <div className="lp-wrap">
          <div className="lp-head-row">
            <div>
              <div className="pv-eyebrow">06 / Quick start</div>
              <h2 className="pv-sec-title lp-mt">Submit a <em>first record</em></h2>
            </div>
            <p className="pv-lede lp-head-row__p">Choose Python, TypeScript, or curl.</p>
          </div>
          <div className="lp-qs">
            <QuickStartCode onGetKey={() => {
              trackEvent("quickstart.key", { location: "landing" });
              scrollToFreeTrial();
            }} />
            <div className="lp-paths">
              <div className="lp-path">
                <span className="lp-path__ib"><PvIcon name="terminal" /></span>
                <div>
                  <h3 className="lp-path__t">REST API</h3>
                  <p className="lp-path__p">Send the hash using a <code className="lp-code">kd_</code> key.</p>
                  <a href="/docs" className="pv-lk lp-path__a">Full docs</a>
                </div>
              </div>
              <div className="lp-path">
                <span className="lp-path__ib"><PvIcon name="mcp" /></span>
                <div>
                  <h3 className="lp-path__t">MCP / x402</h3>
                  <p className="lp-path__p">Call MCP tools or pay through an x402 request.</p>
                  <a href="/for-agents" className="pv-lk lp-path__a">Agent guide</a>
                </div>
              </div>
              <div className="lp-path">
                <span className="lp-path__ib"><PvIcon name="wallet" /></span>
                <div>
                  <h3 className="lp-path__t">Web UI</h3>
                  <p className="lp-path__p">Sign in with a wallet and choose a file to hash locally.</p>
                  <button type="button" className="pv-lk lp-path__a" onClick={() => handleConnect()}>Connect wallet</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-sec lp-sec--deep">
        <div className="lp-wrap">
          <div className="pv-eyebrow">07 / Agent services</div>
          <div className="lp-stack">
            {[
              { id: "Wallet", label: "Identity", desc: "Who is the agent?", icon: "agent" as const },
              { id: "AP2", label: "Authority", desc: "Is it authorized?", icon: "key" as const },
              { id: "MCP", label: "Communication", desc: "What did it request?", icon: "mcp" as const },
              { id: "x402", label: "Payments", desc: "What did it pay?", icon: "coins" as const },
              { id: "Kallido", label: "Stated rationale", desc: "Why did it act?", icon: "anchor" as const, highlight: true },
            ].map((pillar) => (
              <div key={pillar.id} className={`lp-pillar${pillar.highlight ? " is-hi" : ""}`}>
                <span className="lp-pillar__ib"><PvIcon name={pillar.icon} /></span>
                <span className="lp-pillar__id zo-t">{pillar.id}</span>
                <span className="lp-pillar__label zo-t">{pillar.label}</span>
                <span className="lp-pillar__desc">{pillar.desc}</span>
              </div>
            ))}
          </div>
          <p className="pv-lede lp-stack__note">
            The Kallido Specification covers intent.{" "}
            <strong>Solana provides an independent timestamp for the hash.</strong>
          </p>
        </div>
      </section>

      <section className="lp-sec">
        <div className="lp-wrap">
          <div className="lp-head-row">
            <div>
              <div className="pv-eyebrow">08 / Examples</div>
              <h2 className="pv-sec-title lp-mt">Which decision <em>needs a record?</em></h2>
            </div>
            <p className="pv-lede lp-head-row__p">These examples use pseudocode. Each starts with an action that someone may need to review later.</p>
          </div>
          <div className="lp-cases">
            {[
              { id: "trading", icon: "rank" as const, title: "Trading agent", tag: "Risk limits", text: <>Record the position limit and proposed order <em>before</em> sending the order. A reviewer can check the rule in effect at the time.</>, code: `plan = {"actor": "trading-agent-demo",
        "action": "Reduce exposure",
        "rationale": "Position exceeds desk limit"}
entry = anchor_local_json(plan)
wait_until_final(entry)
send_order(plan)` },
              { id: "research", icon: "standard" as const, title: "Research agent", tag: "Attribution", text: <>Hash the draft with its source list. Readers with a copy can check which version you published.</>, code: `draft = {"text": report, "sources": references}
entry = anchor_local_json(draft)
wait_until_final(entry)
publish(draft, entry["record_url"])` },
              { id: "support", icon: "webhook" as const, title: "Support agent", tag: "Review", text: <>Keep a fingerprint of each reply so the team can check the wording during a dispute.</>, code: `for reply in queue:
    entry = anchor_local_text(reply)
    wait_until_final(entry)
    send(reply)` },
              { id: "fleet", icon: "fleet" as const, title: "Fleet operator", tag: "Batch", text: <>Group hashes from several agents. Submit up to {BATCH_RECORD_LIMIT} records per request. For the current unit price, see <code className="lp-code">/v1/pricing</code>.</>, code: `# The batch limit is ${BATCH_RECORD_LIMIT} records.
files = [{"hash": digest(data), "name": name}
         for name, data in samples]
batch = post("/v1/records/batch", {"files": files})
review_each(batch["results"])` },
            ].map((uc) => (
              <article key={uc.id} className="lp-case-card" data-testid={`card-usecase-${uc.id}`}>
                <div className="lp-case-card__head">
                  <span className="lp-path__ib"><PvIcon name={uc.icon} /></span>
                  <h3 className="lp-case-card__t">{uc.title}</h3>
                  <span className="pv-tag pv-tag--q" style={{ marginLeft: "auto" }}><span className="zo-t">{uc.tag}</span></span>
                </div>
                <p className="lp-case-card__p">{uc.text}</p>
                <CodeBlock code={uc.code} lang="python" className="lp-case-card__code" />
              </article>
            ))}
          </div>
          <div className="lp-center">
            <a href="/for-agents" className="pv-btn pv-btn--line">
              <span className="zo-t">Read the agent guide</span><span className="pv-arr">→</span>
            </a>
          </div>
        </div>
      </section>

      <section id="kallido" className="lp-sec lp-sec--deep">
        <div className="lp-wrap">
          <div className="lp-head-row">
            <div>
              <div className="pv-eyebrow">09 / Alignment</div>
              <h2 className="pv-sec-title lp-mt">Link intent <em>to outcome</em></h2>
            </div>
            <p className="pv-lede lp-head-row__p">
              Anchor the plan <em>before</em> acting. Once the result is available, reference the intent record so a reviewer can follow both entries.
            </p>
          </div>
          <div className="lp-four">
            {[
              { step: "1", label: "Intend", desc: "Write the action and rationale.", icon: "decision" as const },
              { step: "2", label: "Anchor", desc: "Wait for a final intent record.", icon: "anchor" as const },
              { step: "3", label: "Act", desc: "Keep the ID with the action.", icon: "act" as const },
              { step: "4", label: "Link", desc: "Anchor the result with the intent ID.", icon: "verify" as const },
            ].map((s, i) => (
              <div key={s.step} className={`lp-four__step${i === 1 ? " is-hi" : ""}`}>
                <span className="lp-four__ib"><PvIcon name={s.icon} /><span className="lp-four__n"><span className="zo-t">{s.step}</span></span></span>
                <h3 className="lp-four__t">{s.label}</h3>
                <p className="lp-four__p">{s.desc}</p>
                {i < 3 && <svg className="lp-four__arrow" viewBox="0 0 28 14" aria-hidden="true"><path d="M1 7h20" stroke="currentColor" strokeWidth="1.3" /><path d="M20 2.5l7 4.5-7 4.5z" fill="currentColor" /></svg>}
              </div>
            ))}
          </div>
          <div className="lp-center">
            <a href="/for-agents#workflow" className="pv-btn pv-btn--line">
              <span className="zo-t">See the Python example</span><span className="pv-arr">→</span>
            </a>
          </div>

          <div className="lp-x402">
            <div>
              <div className="lp-x402__head">
                <span className="lp-path__ib"><PvIcon name="coins" /></span>
                <span className="pv-tag pv-tag--accent"><span className="zo-t">x402</span></span>
                <h3 className="lp-x402__t">Pay without an API key</h3>
              </div>
              <p className="pv-lede lp-mt-s">
                Request a quote without credentials. An x402 wallet can authorize USDC on Solana and repeat the request with a signed payment. The hash lands on the same chain.
              </p>
              <div className="lp-tags">
                {["No API key", "USDC on Solana", "SPL token", `${price} / record`, "Signed payment"].map((tag) => (
                  <span key={tag} className="pv-tag pv-tag--q"><span className="zo-t">{tag}</span></span>
                ))}
              </div>
              <div className="lp-row-btns lp-mt">
                <a href="/for-agents#x402" className="pv-btn pv-btn--accent pv-btn--sm"><span className="zo-t">Full x402 guide</span><span className="pv-arr">→</span></a>
                <a href="/docs" className="pv-btn pv-btn--ghost pv-btn--sm"><span className="zo-t">REST docs</span></a>
              </div>
            </div>
            <div className="lp-x402__seq">
              <SequenceDiagram
                label="The agent sends a hash, gets a USDC quote, signs the payment and retries. Kallido settles on Solana and returns a record ID."
                actors={[{ id: "agent", label: "AGENT", sub: "x402 wallet" }, { id: "pv", label: "KALLIDO", sub: "API" }, { id: "sol", label: "SOLANA", sub: "ledger" }]}
                messages={[
                  { from: "agent", to: "pv", label: "POST /v1/records", note: "hash only, no API key" },
                  { from: "pv", to: "agent", label: `402 · quote ${price} USDC`, tone: "warn" },
                  { from: "agent", to: "agent", label: "sign transfer", note: "wallet approves", tone: "accent" },
                  { from: "agent", to: "pv", label: "retry + X-PAYMENT", tone: "accent" },
                  { from: "pv", to: "sol", label: "settle + memo", note: "one transaction" },
                  { from: "sol", to: "pv", label: "final · slot", tone: "ok" },
                  { from: "pv", to: "agent", label: "201 · record_id", tone: "ok" },
                ]}
              />
            </div>
          </div>
        </div>
      </section>
      <section id="how-it-works" className="lp-sec">
        <div className="lp-wrap">
          <div className="lp-head-row">
            <div>
              <div className="pv-eyebrow">10 / How it works</div>
              <h2 className="pv-sec-title lp-mt">Intend → Anchor → <em>Act</em></h2>
            </div>
            <p className="pv-lede lp-head-row__p">Keep the plan, check the anchor, then carry out the action.</p>
          </div>
          <DecideProveActSteps />
          <div className="lp-center">
            <a href="#free-trial" className="pv-btn pv-btn--accent"><span className="zo-t">Try it with your agent</span><span className="pv-arr">→</span></a>
          </div>
        </div>
      </section>

      <section id="pricing" className="lp-sec lp-sec--deep">
        <div className="lp-wrap lp-price">
          <div>
            <div className="pv-eyebrow">11 / Pricing</div>
            <h2 className="pv-sec-title lp-mt">Pay per record. <em>Start with 10 free.</em></h2>
            <p className="pv-lede lp-mt-s">Check the live price before you submit.</p>
            <p className="pv-lede lp-mt-s" style={{ color: "var(--pv-ink-mid)" }}>Pay with USDC on Solana, with $KALLIDO, or by card.</p>
          </div>
          <div className="lp-price__card">
            <div className="lp-price__head">
              <span className="pv-stat lp-price__v">{pricing ? price : "$—"}</span>
              <span className="pv-mono-caps" style={{ color: "var(--pv-ink-mid)" }}>per record</span>
            </div>
            <p className="lp-price__sub">No subscription required.{pricing ? null : " Check /v1/pricing for the current rate."}</p>
            <ul className="lp-price__list">
              {[<strong key="u">Pay as you go</strong>, "Record ID and transaction link", "Public record lookup", "PDF record sheet with QR code", "Hash anchored on Solana"].map((item, i) => (
                <li key={i}><PvIcon name="check" /><span>{item}</span></li>
              ))}
            </ul>
            <button type="button" className="pv-btn pv-btn--accent pv-btn--block" onClick={() => handleConnect()}><span className="zo-t">Get started</span><span className="pv-arr">→</span></button>
          </div>
        </div>
      </section>

      <section id="integrations" className="lp-sec">
        <div className="lp-wrap">
          <div className="lp-head-row">
            <div>
              <div className="pv-eyebrow">12 / Integrations</div>
              <h2 className="pv-sec-title lp-mt">Choose how <em>to connect.</em></h2>
            </div>
            <p className="pv-lede lp-head-row__p">Use REST or MCP. Check availability before adding another integration.</p>
          </div>
          <div className="pv-lines lp-protos">
            {[
              { icon: "mcp" as const, name: "MCP", desc: "Model Context Protocol" },
              { icon: "coins" as const, name: "x402", desc: "HTTP-native payments" },
              { icon: "token" as const, name: "Commerce", desc: "Commerce checkout" },
              { icon: "agent" as const, name: "Solana wallets", desc: "Phantom · Solflare · Backpack" },
              { icon: "terminal" as const, name: "REST API", desc: "Any language, one POST" },
              { icon: "block" as const, name: "GitHub Action", desc: "Coming soon" },
            ].map((item) => (
              <div key={item.name} className="lp-proto">
                <PvIcon name={item.icon} className="lp-proto__ic" />
                <p className="lp-proto__n">{item.name}</p>
                <p className="lp-proto__d">{item.desc}</p>
              </div>
            ))}
          </div>
          <div className="lp-center lp-center--col">
            <a href="/agents" className="pv-btn pv-btn--line"><span className="zo-t">View all integrations</span><span className="pv-arr">→</span></a>
            <p className="lp-small">Looking for MCP? <a href="/mcp">MCP Server</a></p>
          </div>
        </div>
      </section>

      <section id="x402" className="lp-sec lp-sec--deep">
        <div className="lp-wrap">
          <div className="lp-head-row">
            <div>
              <div className="pv-eyebrow">13 / Solana · x402</div>
              <h2 className="pv-sec-title lp-mt">Pay with USDC.<br /><em>Use an x402 wallet.</em></h2>
            </div>
            <p className="pv-lede lp-head-row__p">
              For a new record, the service quotes {price} payable in USDC on Solana (see <code className="lp-code">/v1/pricing</code>). Review the terms before signing.
            </p>
          </div>
          <div className="lp-x3">
            {[
              { n: "1", t: "Send a hash", p: "Start without an API key.", id: "code-x402-step1", lang: "text", code: `POST /v1/records
Content-Type: application/json

{"name": "sample-plan.txt",
 "hash": "a51374d6…3204a246"}` },
              { n: "2", t: "Review the quote", p: "Read the payment options in accepts.", id: "code-x402-step2", lang: "text", code: `HTTP 402 Payment Required
{"x402Version": 1,
 "accepts": [{
   "scheme": "exact",
   "price": "${price}",
   "network": "solana:5eykt4…Kvdp"
 }]}` },
              { n: "3", t: "Sign and retry", p: "Repeat the request with a signed payment. Check the returned status.", id: "code-x402-step3", lang: "text", code: `POST /v1/records
X-PAYMENT: <signed payment>

HTTP 201 Created
{"record_id": "<uuid>",
 "status": "pending",
 "record_url": "…/record/<uuid>"}` },
            ].map((s) => (
              <div key={s.n} className="lp-x3__step">
                <div className="lp-x3__head"><span className="lp-x3__n"><span className="zo-t">{s.n}</span></span><h3 className="lp-x3__t">{s.t}</h3></div>
                <p className="lp-x3__p">{s.p}</p>
                <div data-testid={s.id}><CodeBlock code={s.code} lang={s.lang} className="lp-x3__code" /></div>
              </div>
            ))}
          </div>
          <div className="lp-mt">
            <CodeBlock
              lang="python"
              title="Python example · supply your own wallet adapter"
              code={`import base64, hashlib, json, requests

def submit_sample(data, approve_and_sign):
    url = "https://kallido.xyz/v1/records"
    body = {"hash": hashlib.sha256(data).hexdigest()}
    reply = requests.post(url, json=body, timeout=30)
    if reply.status_code == 402:
        offer = reply.json()["accepts"][0]
        # Check the amount, asset, network and recipient before signing.
        payment = approve_and_sign(offer)
        encoded = base64.b64encode(json.dumps(payment).encode()).decode()
        reply = requests.post(url, json=body, timeout=30,
                              headers={"X-PAYMENT": encoded})
    reply.raise_for_status()
    return reply.json()`}
            />
          </div>
          <div className="lp-tags">
            {["USDC", "Solana mainnet", "~400 ms slots", "No account needed", `${price} / record`].map((label) => (
              <span key={label} className="pv-tag pv-tag--q"><span className="zo-t">{label}</span></span>
            ))}
          </div>
          <div className="lp-quote">
            <p className="lp-quote__t">Payment and anchoring share one network.</p>
            <p className="pv-lede lp-mt-s">
              Solana settles the payment and carries the record. Open the returned record URL to follow finality.
            </p>
            <div className="lp-row-btns lp-mt">
              <a href="/for-agents#x402" className="pv-btn pv-btn--line pv-btn--sm"><span className="zo-t">Read the x402 guide</span><span className="pv-arr">→</span></a>
              <a href="/#free-trial" className="pv-btn pv-btn--ghost pv-btn--sm"><span className="zo-t">Try 10 free records</span></a>
            </div>
          </div>
        </div>
      </section>

      <section id="faq" className="lp-sec">
        <div className="lp-wrap lp-faq">
          <div>
            <div className="pv-eyebrow">14 / FAQ</div>
            <h2 className="pv-sec-title lp-mt">Questions about <em>records</em></h2>
          </div>
          <Accordion type="single" collapsible className="lp-acc">
            {homeFaq.map((f) => (
              <AccordionItem key={f.id} value={f.id} id={f.id} className="lp-acc__item">
                <AccordionTrigger className="lp-acc__q">{f.q}</AccordionTrigger>
                <AccordionContent className="lp-acc__a">{f.a}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </div>
      </section>

      <section className="lp-sec lp-final">
        <div className="lp-wrap lp-final__in">
          <PvMark className="lp-final__mark" />
          <h2 className="pv-sec-title">Anchor your <em>first decision</em></h2>
          <p className="pv-lede">Try 10 records. After the trial, pay {price} per record.</p>
          <div className="lp-row-btns" style={{ justifyContent: "center" }}>
            <a href="#free-trial" className="pv-btn pv-btn--accent pv-btn--lg"><PvIcon name="key" /><span className="zo-t">Start free</span></a>
            <button type="button" className="pv-btn pv-btn--line pv-btn--lg" onClick={() => handleConnect()}><PvIcon name="wallet" /><span className="zo-t">Connect wallet</span></button>
          </div>
        </div>
      </section>
      </main>
      <PublicSiteFooter />
      <WalletLoginModal 
        open={isLoginModalOpen} 
        onOpenChange={setIsLoginModalOpen} 
        redirectTo={loginRedirectTo}
      />
    </div>
  );
}
