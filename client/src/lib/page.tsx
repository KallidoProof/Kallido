import { lazy, useState, type ComponentType } from "react";

type PageModule = { default: ComponentType<any> };
export type Page = ComponentType<any> & { preload: () => Promise<unknown> };

/**
 * A route component whose code loads on demand, but which renders without a
 * Suspense pass once that code is in memory. Preloading a page before navigating
 * therefore never flashes the loading screen.
 */
export function page(load: () => Promise<PageModule>): Page {
  let ready: ComponentType<any> | null = null;
  let pending: Promise<PageModule> | null = null;
  const preload = () => {
    pending ??= load().then(
      (mod) => { ready = mod.default; return mod; },
      (error) => { pending = null; throw error; },
    );
    return pending;
  };
  const Deferred = lazy(preload);
  function RoutePage(props: Record<string, unknown>) {
    // Chosen once per mount: switching component types mid-life would remount the page.
    const [View] = useState<ComponentType<any>>(() => ready ?? Deferred);
    return <View {...props} />;
  }
  return Object.assign(RoutePage, { preload });
}
