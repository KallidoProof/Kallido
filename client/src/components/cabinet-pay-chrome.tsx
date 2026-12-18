import type { ReactNode } from "react";
import { Link } from "wouter";
import { BrandLogo } from "@/components/pv/brand";
import { PvIcon } from "@/components/pv/icons";
import "@/styles/cabinet-pay.css";

export function CabinetPayBar({ brandHref = "/", brandTestId, children }: { brandHref?: string; brandTestId?: string; children: ReactNode }) {
  const brand = (
    <span className="cp-bar__brand"><BrandLogo /></span>
  );
  return (
    <header className="cp-bar">
      <div className="cp-wrap cp-bar__in">
        {brandHref.startsWith("/dashboard") ? (
          <Link href={brandHref} data-testid={brandTestId} aria-label="Kallido dashboard">{brand}</Link>
        ) : (
          <a href={brandHref} data-testid={brandTestId} aria-label="Kallido home">{brand}</a>
        )}
        <nav className="cp-bar__nav" aria-label="Account">{children}</nav>
      </div>
    </header>
  );
}

export type CabinetStep = { label: string; state: "done" | "now" | "next" };

export function CabinetSteps({ steps, label }: { steps: CabinetStep[]; label: string }) {
  return (
    <ol className="cp-steps" aria-label={label}>
      {steps.map((s, i) => (
        <li key={s.label} className={`cp-step is-${s.state}`} aria-current={s.state === "now" ? "step" : undefined}>
          <span className="cp-step__n" aria-hidden="true">
            {s.state === "done" ? <PvIcon name="check" /> : <span className="zo-t">{i + 1}</span>}
          </span>
          <span className="cp-step__l">{s.label}</span>
          <span className="cp-sr">{s.state === "done" ? "(done)" : s.state === "now" ? "(current step)" : ""}</span>
          {i < steps.length - 1 ? <span className="cp-step__line" aria-hidden="true" /> : null}
        </li>
      ))}
    </ol>
  );
}
