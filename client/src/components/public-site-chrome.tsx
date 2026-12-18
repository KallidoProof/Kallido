import { useEffect, useRef, useState } from "react";
import { trackEvent } from "@/lib/analytics";
import { useTheme } from "@/lib/theme";
import { PvIcon, PvMark } from "@/components/pv/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  PUBLIC_SITE_NAME, PUBLIC_FOOTER_COLUMNS, PUBLIC_PRIMARY_CTA,
  PUBLIC_PRIMARY_NAV, PUBLIC_DEVELOPER_NAV, PUBLIC_MORE_NAV,
} from "@shared/public-site";

type PublicSiteHeaderProps = {
  howItWorksHref?: string;
  onConnect?: () => void;
  paper?: boolean;
};

const TESTIDS: Record<string, string> = {
  "/how-it-works": "how-it-works",
  "/explorer": "explorer",
  "/rankings": "agents",
  "/standard": "standard",
  "/token": "token",
};

function isCurrent(href: string): boolean {
  if (typeof window === "undefined") return false;
  const path = window.location.pathname;
  return href !== "/" && (path === href || path.startsWith(`${href}/`));
}

export function PublicSiteHeader({ howItWorksHref, onConnect }: PublicSiteHeaderProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const { theme, toggle } = useTheme();
  const surface = theme === "dark" ? "dark" : "paper";

  useEffect(() => {
    const existingTarget = document.getElementById("main-content");
    const target = existingTarget ?? document.querySelector("main") ?? headerRef.current?.nextElementSibling;
    if (!(target instanceof HTMLElement)) return;
    const restore: Array<() => void> = [];
    for (const [attribute, value] of [["id", "main-content"], ["tabindex", "-1"]]) {
      if (target.hasAttribute(attribute) && !(attribute === "id" && !existingTarget)) continue;
      const previous = target.getAttribute(attribute);
      target.setAttribute(attribute, value);
      restore.push(() => {
        if (target.getAttribute(attribute) === value) {
          if (previous === null) target.removeAttribute(attribute);
          else target.setAttribute(attribute, previous);
        }
      });
    }
    return () => restore.forEach(undo => undo());
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const controls = new AbortController();
    document.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      setMobileOpen(false);
      mobileTriggerRef.current?.focus();
    }, { signal: controls.signal });
    return () => controls.abort();
  }, [mobileOpen]);

  const handlePrimaryActionClick = (place: "desktop" | "mobile") => {
    trackEvent("nav.primary", {
      page: window.location.pathname,
      destination: PUBLIC_PRIMARY_CTA.href,
      surface: place,
    });
  };

  const hrefFor = (href: string) => (href === "/how-it-works" && howItWorksHref ? howItWorksHref : href);

  return (
    <>
      <a href="#main-content" className="pv-skip" onClick={() => setMobileOpen(false)}>Skip to content</a>
      <header
        ref={headerRef}
        className={`pv-mast pv-nav${scrolled ? " is-scrolled" : ""}${mobileOpen ? " is-open" : ""}`}
        data-brand-surface={surface}
        data-brand-logo={surface === "dark" ? "dark" : "light"}
        data-brand-fonts="Libre Baskerville|DM Sans|IBM Plex Mono"
        data-brand-palette="ledger"
      >
        <div className="pv-nav__in">
          <a href="/" className="pv-nav__brand" data-testid="nav-brand" aria-label={`${PUBLIC_SITE_NAME} home`}>
            <PvMark />
            <span>{PUBLIC_SITE_NAME}</span>
          </a>

          <nav className="pv-nav__links pv-nav-wide" aria-label="Primary navigation">
            {PUBLIC_PRIMARY_NAV.slice(0, 3).map(({ href, label }) => (
              <a key={href} href={hrefFor(href)} className="pv-lk" aria-current={isCurrent(href) ? "page" : undefined} data-testid={`link-nav-${TESTIDS[href]}`}>
                {label}
              </a>
            ))}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="pv-lk" aria-label="Developers menu" data-testid="button-nav-developers">
                  Developers
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" sideOffset={14} className="w-72 border-[1.3px] border-foreground p-2">
                {PUBLIC_DEVELOPER_NAV.map(({ href, label, description }) => (
                  <DropdownMenuItem key={href} asChild className="cursor-pointer p-0 focus:bg-secondary">
                    <a href={href} className="flex flex-col items-start gap-1.5 p-3">
                      <span className="zo-t text-[0.82rem] font-semibold text-foreground">{label}</span>
                      <span className="text-[0.74rem] leading-snug text-muted-foreground">{description}</span>
                    </a>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {PUBLIC_PRIMARY_NAV.slice(3).map(({ href, label }) => (
              <a key={href} href={href} className="pv-lk" aria-current={isCurrent(href) ? "page" : undefined} data-testid={`link-nav-${TESTIDS[href]}`}>
                {label}
              </a>
            ))}
          </nav>

          <div className="pv-nav__right">
            {onConnect && (
              <button type="button" className="pv-lk" onClick={onConnect}>
                Connect
              </button>
            )}
            <a
              href={PUBLIC_PRIMARY_CTA.href}
              onClick={() => handlePrimaryActionClick("desktop")}
              className="pv-btn pv-btn--accent pv-btn--sm"
              data-testid="nav-trial-desktop"
            >
              <span className="zo-t">{PUBLIC_PRIMARY_CTA.label}</span>
            </a>
            <a
              href={PUBLIC_PRIMARY_CTA.href}
              onClick={() => handlePrimaryActionClick("mobile")}
              className="pv-btn pv-btn--accent pv-btn--sm pv-btn--mobile"
              data-testid="nav-trial-mobile"
            >
              <span className="zo-t">{PUBLIC_PRIMARY_CTA.label}</span>
            </a>
            <button type="button" className="pv-sq" onClick={toggle} aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} data-testid="button-theme-toggle">
              <PvIcon name={theme === "dark" ? "sun" : "moon"} />
            </button>
            <button
              ref={mobileTriggerRef}
              type="button"
              className="pv-sq pv-nav__menu"
              aria-expanded={mobileOpen}
              aria-controls="public-mobile-navigation"
              aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
              data-testid="nav-toggle"
              onClick={() => setMobileOpen((open) => !open)}
            >
              <PvIcon name={mobileOpen ? "close" : "menu"} />
            </button>
          </div>
        </div>

        {mobileOpen && (
          <nav id="public-mobile-navigation" className="pv-mnav" aria-label="Mobile navigation">
            {PUBLIC_PRIMARY_NAV.map(({ href, label }) => (
              <a key={href} href={hrefFor(href)} className="pv-lk" onClick={() => setMobileOpen(false)} data-testid={`link-mobile-${TESTIDS[href]}`}>
                {label}
              </a>
            ))}
            {PUBLIC_DEVELOPER_NAV.map(({ href, label }) => (
              <a key={href} href={href} className="pv-lk" onClick={() => setMobileOpen(false)}>
                {label}
              </a>
            ))}
            {PUBLIC_MORE_NAV.filter(({ href }) => !PUBLIC_DEVELOPER_NAV.some((d) => d.href === href)).map(({ href, label }) => (
              <a key={href} href={href} className="pv-lk" onClick={() => setMobileOpen(false)}>
                {label}
              </a>
            ))}
            {onConnect && (
              <button type="button" className="pv-btn pv-btn--line pv-btn--block" style={{ marginTop: 16 }} onClick={onConnect}>
                <PvIcon name="wallet" /> <span className="zo-t">Connect wallet</span>
              </button>
            )}
          </nav>
        )}
      </header>
    </>
  );
}

export function PublicSiteFooter(_props: { paper?: boolean }) {
  return (
    <footer className="pv-colophon pv-footer">
      <div className="pv-footer__in">
        <div>
          <a href="/" className="pv-nav__brand" aria-label={`${PUBLIC_SITE_NAME} home`}>
            <PvMark />
            <span>{PUBLIC_SITE_NAME}</span>
          </a>
          <p className="mt-5 max-w-xs text-sm text-pv-ink-soft">
            Anchor a plan on Solana. Follow it through to the outcome.
          </p>
        </div>
        {PUBLIC_FOOTER_COLUMNS.map(({ heading, links }) => (
          <div key={heading}>
            <h2>{heading}</h2>
            <ul>
              {links.map(({ href, label }) => (
                <li key={href}><a href={href}>{label}</a></li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="pv-footer__base">
        <span>© {new Date().getFullYear()} Kallido · before the action</span>
        <span>
          Powered by{" "}
          <a href="https://solana.com/" target="_blank" rel="noopener noreferrer">Solana</a>
        </span>
      </div>
    </footer>
  );
}
