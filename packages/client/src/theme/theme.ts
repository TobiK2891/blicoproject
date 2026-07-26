import { createSignal } from "solid-js";

/**
 * Light/dark theme. A module-global signal rather than a context provider —
 * there is exactly one theme and no subtree ever wants a different one, so a
 * provider would be ceremony without benefit. See ADR 0018.
 */

export type Theme = "light" | "dark";

const STORAGE_KEY = "blico-theme";

function initialTheme(): Theme {
  // The inline script in index.html has normally set data-theme already (that is
  // what prevents the light flash); mirror it rather than re-deciding.
  try {
    const attr = document.documentElement.getAttribute("data-theme");
    if (attr === "light" || attr === "dark") return attr;
  } catch {
    /* no document */
  }
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    /* localStorage blocked */
  }
  try {
    if (window.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
  } catch {
    /* no matchMedia */
  }
  return "light";
}

function apply(theme: Theme): void {
  try {
    document.documentElement.setAttribute("data-theme", theme);
  } catch {
    /* no document */
  }
}

const initial = initialTheme();
apply(initial);
const [theme, setThemeSignal] = createSignal<Theme>(initial);

/** Reactive accessor for the current theme. */
export const useTheme = () => theme;

export function setTheme(next: Theme): void {
  setThemeSignal(next);
  apply(next);
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* ignore */
  }
}

export function toggleTheme(): void {
  setTheme(theme() === "dark" ? "light" : "dark");
}
