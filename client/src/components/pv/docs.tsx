import { useEffect, useState, type ReactNode } from "react";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon, type PvIconName } from "./icons";
import "@/styles/docs.css";


export type DocNavItem = { id: string; label: string; count?: number };

export const DOC_GUIDES: { href: string; label: string; testId: string }[] = [
  { href: "/docs", label: "API Reference", testId: "link-api-reference" },
  { href: "/docs/decision-records", label: "Decision Records", testId: "link-decision-record-guide" },
  { href: "/docs/trading", label: "Trading", testId: "link-trading-guide" },
  { href: "/docs/incident-events", label: "Incident events", testId: "link-incidents-guide" },
];

function useActiveSection(ids: string[]): string | null {
  const [active, setActive] = useState<string | null>(ids[0] ?? null);
  const key = ids.join("|");
  useEffect(() => {
    const nodes = ids.map((id) => document.getElementById(id)).filter(Boolean) as HTMLElement[];
    if (!nodes.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-90px 0px -65% 0px", threshold: 0 },
    );
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return active;
}

export function DocsLayout({
  eyebrow,
  title,
  titleTestId,
  lede,
  heroAside,
  nav,
  current,
  children,
}: {
  eyebrow: string;
  title: ReactNode;
  titleTestId?: string;
  lede?: ReactNode;
  heroAside?: ReactNode;
  nav: DocNavItem[];
  current: string;
  children: ReactNode;
}) {
  const active = useActiveSection(nav.map((n) => n.id));
  return (
    <div className="dc-page">
      <PublicSiteHeader />
      <main id="main-content" tabIndex={-1}>
        <header className="dc-hero">
          <div className="dc-wrap dc-hero__in">
            <div>
              <nav className="dc-crumbs" aria-label="Documentation">
                {DOC_GUIDES.map((g) => (
                  <a key={g.href} href={g.href} aria-current={g.href === current ? "page" : undefined} data-testid={g.testId}>
                    <span className="zo-t">{g.label}</span>
                  </a>
                ))}
              </nav>
              <div className="pv-eyebrow dc-hero__eyebrow">{eyebrow}</div>
              <h1 className="pv-display dc-hero__t" data-testid={titleTestId}>{title}</h1>
              {lede ? <div className="pv-lede dc-hero__p">{lede}</div> : null}
            </div>
            {heroAside ? <div className="dc-hero__aside">{heroAside}</div> : null}
          </div>
        </header>

        <div className="dc-wrap dc-body">
          <nav className="dc-toc" aria-label="On this page">
            <div className="dc-toc__label"><span className="zo-t">On this page</span></div>
            <ol>
              {nav.map((n) => (
                <li key={n.id} className={active === n.id ? "is-on" : undefined}>
                  <a href={`#${n.id}`} aria-current={active === n.id ? "location" : undefined}>
                    <span>{n.label}</span>
                    {n.count !== undefined ? <span className="dc-toc__n">{n.count}</span> : null}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          <div className="dc-main">{children}</div>
        </div>
      </main>
      <PublicSiteFooter />
    </div>
  );
}

export function DocSection({
  id,
  num,
  title,
  icon,
  testId,
  aside,
  children,
}: {
  id: string;
  num?: string;
  title: ReactNode;
  icon?: PvIconName;
  testId?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="dc-sec" data-testid={testId}>
      <div className="dc-sec__head">
        {num ? <span className="dc-sec__num" aria-hidden="true">§{num}</span> : null}
        {icon ? <span className="dc-sec__ic" aria-hidden="true"><PvIcon name={icon} /></span> : null}
        <h2 className="dc-sec__t">{title}</h2>
        {aside ? <div className="dc-sec__aside">{aside}</div> : null}
      </div>
      <div className="dc-sec__b">{children}</div>
    </section>
  );
}

export function DocNote({ tone = "accent", title, children, testId }: { tone?: "accent" | "ok" | "warn" | "bad"; title?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <div className={`dc-note dc-note--${tone}`} data-testid={testId}>
      {title ? <p className="dc-note__t">{title}</p> : null}
      <div className="dc-note__b">{children}</div>
    </div>
  );
}

export function DocLinkCard({ href, icon, title, text, cta, testId, ctaTestId }: { href: string; icon: PvIconName; title: string; text: string; cta: string; testId?: string; ctaTestId?: string }) {
  return (
    <div className="dc-link" data-testid={testId}>
      <span className="dc-link__ic" aria-hidden="true"><PvIcon name={icon} /></span>
      <div className="dc-link__b">
        <h3 className="dc-link__t">{title}</h3>
        <p className="dc-link__p">{text}</p>
      </div>
      <a href={href} className="pv-btn pv-btn--line pv-btn--sm" data-testid={ctaTestId}>
        <span className="zo-t">{cta}</span><span className="pv-arr">→</span>
      </a>
    </div>
  );
}
