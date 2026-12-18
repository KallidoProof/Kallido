import type { ReactNode } from "react";
import { BrandLogo } from "@/components/pv/brand";
import { PvIcon, type PvIconName } from "@/components/pv/icons";
import "@/styles/cabinet-home.css";


export function CabinetBar({ children }: { children: ReactNode }) {
  return (
    <header className="pv-toolbar ch-bar">
      <div className="ch-wrap ch-bar__in">
        <a href="/" className="ch-bar__brand" data-testid="nav-brand">
          <BrandLogo />
        </a>
        <span className="ch-bar__tag"><span className="zo-t">Account</span></span>
        <nav className="ch-bar__nav" aria-label="Account navigation">{children}</nav>
      </div>
    </header>
  );
}

export function CabinetPanel({
  id,
  num,
  icon,
  title,
  description,
  action,
  tone,
  children,
  testId,
  bodyClassName,
}: {
  id?: string;
  num?: string;
  icon?: PvIconName;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  tone?: "accent";
  children?: ReactNode;
  testId?: string;
  bodyClassName?: string;
}) {
  return (
    <section id={id} className={`ch-panel${tone ? ` ch-panel--${tone}` : ""}`} data-testid={testId}>
      <div className="ch-panel__head">
        <div className="ch-panel__row">
          <div className="ch-panel__title">
            {num ? <span className="ch-panel__num" aria-hidden="true">§{num}</span> : null}
            {icon ? <span className="ch-panel__ic" aria-hidden="true"><PvIcon name={icon} /></span> : null}
            <h2 className="ch-panel__t">{title}</h2>
          </div>
          {action ? <div className="ch-panel__act">{action}</div> : null}
        </div>
        {description ? <div className="ch-panel__d">{description}</div> : null}
      </div>
      {children !== undefined && children !== null && children !== false ? (
        <div className={`ch-panel__b${bodyClassName ? ` ${bodyClassName}` : ""}`}>{children}</div>
      ) : null}
    </section>
  );
}

export function CabinetStat({
  value,
  label,
  icon,
  testId,
  valueTestId,
  tone,
}: {
  value: ReactNode;
  label: string;
  icon?: PvIconName;
  testId?: string;
  valueTestId?: string;
  tone?: "ok" | "warn" | "bad";
}) {
  return (
    <div className={`ch-stat${tone ? ` ch-stat--${tone}` : ""}`} data-testid={testId}>
      <span className="ch-stat__k">
        {icon ? <PvIcon name={icon} /> : null}
        <span className="zo-t">{label}</span>
      </span>
      <span className="pv-stat ch-stat__v" data-testid={valueTestId}>{value}</span>
    </div>
  );
}
