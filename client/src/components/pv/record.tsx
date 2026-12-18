import { useRef, useState, type ReactNode } from "react";
import { hashFile } from "@/lib/hashUtils";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon, PvMark } from "./icons";
import "@/styles/record.css";


export function formatUtc(value: string | number | Date | null | undefined, withSeconds = true): string | null {
  if (value === null || value === undefined || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${withSeconds ? `:${p(d.getUTCSeconds())}` : ""}`;
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}/${d.getUTCFullYear()} at ${time} UTC`;
}

export function HashBlock({
  value,
  label,
  testId,
  copyTestId,
  copyLabel = "Copy hash",
  onCopy,
  group = true,
}: {
  value: string;
  label?: string;
  testId?: string;
  copyTestId?: string;
  copyLabel?: string;
  onCopy?: (value: string) => void;
  group?: boolean;
}) {
  const text = value ?? "";
  const groups = group ? text.match(/.{1,8}/g) ?? [text] : [text];
  return (
    <div className="rc-hash">
      {label ? <div className="rc-hash__label"><span className="zo-t">{label}</span></div> : null}
      <div className="rc-hash__row">
        <p className="rc-hash__v" data-testid={testId}>
          {groups.map((g, i) => (
            <span key={i} className="rc-hash__g">{g}</span>
          ))}
        </p>
        {onCopy ? (
          <button type="button" className="pv-sq rc-hash__copy" onClick={() => onCopy(text)} aria-label={copyLabel} data-testid={copyTestId}>
            <PvIcon name="copy" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

export type TimelineStep = {
  label: string;
  detail: ReactNode;
  state: "done" | "pending" | "off";
};

export function RecordTimeline({ steps, label }: { steps: TimelineStep[]; label: string }) {
  return (
    <ol className="rc-tl" aria-label={label}>
      {steps.map((step, i) => (
        <li key={step.label} className={`rc-tl__s rc-tl__s--${step.state}`}>
          <div className="rc-tl__mark" aria-hidden="true">
            <span className="rc-tl__dot">{step.state === "done" ? <PvIcon name="check" /> : <span className="rc-tl__n">{i + 1}</span>}</span>
            {i < steps.length - 1 ? <span className="rc-tl__line" /> : null}
          </div>
          <div className="rc-tl__body">
            <span className="rc-tl__label">{step.label}</span>
            <span className="rc-tl__detail">{step.detail}</span>
            <span className="rc-sr">{step.state === "done" ? "(done)" : step.state === "pending" ? "(in progress)" : "(not yet)"}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function LocalFileCheck({ expectedHash }: { expectedHash: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<{ name: string; hash: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const check = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      setState({ name: file.name, hash: await hashFile(file) });
    } catch {
      setState(null);
      setError("Could not read the selected file.");
    } finally {
      setBusy(false);
    }
  };

  const match = state ? state.hash.toLowerCase() === expectedHash.toLowerCase() : null;

  return (
    <section className="rc-check" data-testid="panel-local-check" aria-labelledby="rc-check-title">
      <div className="rc-check__head">
        <PvIcon name="verify" />
        <h2 id="rc-check-title" className="zo-t">Check a local file</h2>
      </div>
      <p className="rc-check__p">
        Select the file you want to check. Your browser computes its fingerprint locally.
      </p>
      <button
        type="button"
        className={`rc-drop${dragging ? " is-drag" : ""}`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); void check(e.dataTransfer.files?.[0]); }}
        data-testid="button-local-check"
      >
        <PvIcon name="hash" />
        <span className="zo-t">{busy ? "Hashing…" : "Choose or drop a file"}</span>
      </button>
      <input
        ref={inputRef}
        type="file"
        className="rc-sr"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => { void check(e.target.files?.[0]); e.target.value = ""; }}
        data-testid="input-local-check-file"
      />
      {error ? <p className="rc-check__res rc-check__res--bad" role="alert">{error}</p> : null}
      {state && match !== null ? (
        <div className={`rc-check__res ${match ? "rc-check__res--ok" : "rc-check__res--bad"}`} role="status" data-testid="text-local-check-result">
          <PvIcon name={match ? "check" : "close"} />
          <div>
            <strong>{match ? "Match" : "No match"}</strong>
            <span>
              {match
                ? ` — ${state.name} matches the recorded fingerprint.`
                : ` — ${state.name} has different bytes from the file used for this record.`}
            </span>
            <code className="rc-check__hash">{state.hash}</code>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function RecordLoading({ label }: { label: string }) {
  return (
    <div className="rc-page">
      <PublicSiteHeader />
      <main className="rc-state" aria-busy="true">
        <PvMark className="rc-state__mark" />
        <span className="rc-state__bar" aria-hidden="true"><span /></span>
        <p className="pv-mono-caps">{label}</p>
      </main>
    </div>
  );
}

export function RecordMissing({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="rc-page">
      <PublicSiteHeader />
      <main className="rc-state">
        <span className="rc-state__icon"><PvIcon name="search" /></span>
        <h1 className="pv-display rc-state__t">{title}</h1>
        <p className="pv-lede rc-state__p">{text}</p>
        {action ?? <a href="/" className="pv-btn pv-btn--line"><span className="zo-t">Back to home</span></a>}
      </main>
      <PublicSiteFooter />
    </div>
  );
}

export function RecordRow({ title, caption, children, testId }: { title: string; caption?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="rc-row" data-testid={testId}>
      <div className="rc-row__k">
        <span className="rc-row__t">{title}</span>
        {caption ? <span className="rc-row__c">{caption}</span> : null}
      </div>
      <div className="rc-row__v">{children}</div>
    </section>
  );
}
