import { useEffect } from "react";
import { useLocation } from "wouter";
import { keepHistoryScrollInstant, prefetch } from "@/lib/navigation";

/**
 * Turns plain links to client routes into in-app navigation and fetches a
 * page's code as soon as the pointer reaches its link. Server pages (/privacy,
 * /terms, /v1, downloads, new tabs) keep normal browser navigation.
 */

function linkFrom(event: Event) {
  const a = (event.target as Element | null)?.closest?.("a");
  if (!(a instanceof HTMLAnchorElement) || !a.getAttribute("href")) return null;
  if ((a.target && a.target !== "_self") || a.hasAttribute("download") || a.dataset.reload !== undefined) return null;
  const url = new URL(a.href, window.location.href);
  return url.origin === window.location.origin ? url : null;
}

export function PageTransitions({ isClientRoute }: { isClientRoute: (path: string) => boolean }) {
  const [, navigate] = useLocation();

  useEffect(() => keepHistoryScrollInstant(), []);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const url = linkFrom(event);
      if (!url || !isClientRoute(url.pathname)) return;
      const { pathname, search } = window.location;
      if (url.pathname === pathname && url.search === search) {
        if (url.hash) return; // The browser scrolls to sections of the current page.
        event.preventDefault();
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      event.preventDefault();
      navigate(url.pathname + url.search + url.hash);
    };
    const onIntent = (event: Event) => {
      const url = linkFrom(event);
      if (url && url.pathname !== window.location.pathname && isClientRoute(url.pathname)) prefetch(url.pathname);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("pointerover", onIntent, { passive: true });
    document.addEventListener("focusin", onIntent);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("pointerover", onIntent);
      document.removeEventListener("focusin", onIntent);
    };
  }, [isClientRoute, navigate]);

  return null;
}
