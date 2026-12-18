import { useCallback, useEffect, useState } from "react";
import { useLocation } from "wouter";

export type Theme = "light" | "dark";

const STORAGE_KEY = "pv-theme";
const CHANGE_EVENT = "pv-theme-change";

// client/public/theme.js applies the same rule before the first paint.
const DARK_PREFIXES = [
  "/docs",
  "/developers",
  "/agents",
  "/for-agents",
  "/alignment",
  "/dashboard",
  "/anchor",
  "/settings",
  "/billing",
  "/credits",
  "/checkout",
  "/fleet",
  "/fleets",
  "/admin",
];

export function defaultThemeFor(pathname: string): Theme {
  const path = pathname.toLowerCase();
  return DARK_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)) ? "dark" : "light";
}

export function getStoredTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function setStoredTheme(theme: Theme | null): void {
  try {
    if (theme) window.localStorage.setItem(STORAGE_KEY, theme);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#0B0B0C" : "#F2F1EC");
}

export function useTheme(): { theme: Theme; toggle: () => void } {
  const [location] = useLocation();
  const [stored, setStored] = useState<Theme | null>(() => getStoredTheme());

  useEffect(() => {
    const sync = () => setStored(getStoredTheme());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const theme: Theme = stored ?? defaultThemeFor(location);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const toggle = useCallback(() => {
    setStoredTheme(theme === "dark" ? "light" : "dark");
  }, [theme]);

  return { theme, toggle };
}
