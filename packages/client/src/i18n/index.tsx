/**
 * Internationalisation: English + German, with interpolation, pluralisation and
 * locale-aware number formatting. See ADR 0017.
 *
 * The predecessor's `t()` took no parameters — every sentence containing a value
 * was stitched together at the call site with a template literal. That works for
 * labels and fails for sentences, and German is where it fails first: the
 * language inflects for case and gender, so a translator who only ever sees
 * fragments cannot produce a correct sentence. The map creator is full of
 * numbers, so `t(key, params)` is the shape this project needs.
 */

import {
  createContext,
  createMemo,
  createSignal,
  onMount,
  useContext,
  type Accessor,
  type ParentProps,
} from "solid-js";
import * as i18n from "@solid-primitives/i18n";
import { en } from "./en";
import { de } from "./de";

export type Locale = "en" | "de";

const dictionaries = { en, de };
export const LOCALES: Locale[] = ["en", "de"];
const STORAGE_KEY = "blico-locale";

/** Values substituted into `{placeholder}` slots. Numbers are locale-formatted. */
export type TParams = Record<string, string | number>;

function initialLocale(): Locale {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === "en" || stored === "de") return stored;
  } catch {
    /* localStorage blocked (privacy mode) */
  }
  try {
    if (navigator.language.toLowerCase().startsWith("de")) return "de";
  } catch {
    /* no navigator */
  }
  return "en";
}

function applyLang(locale: Locale): void {
  try {
    document.documentElement.setAttribute("lang", locale);
  } catch {
    /* no document */
  }
}

// Resolve and apply at module load, not on the first manual switch. The
// predecessor only synchronised <html lang> inside setLocale, so a
// German-by-default visitor was served lang="en" until they clicked something —
// which misreports the page language to screen readers and to the browser's own
// hyphenation.
const INITIAL_LOCALE = initialLocale();
applyLang(INITIAL_LOCALE);

/* ------------------------------------------------------------ Intl formatters */

// Intl constructors are expensive enough that building one per call shows up in
// a profile, and `t()` runs on every render of every label.
const numberFormats = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: Locale, maxFractionDigits: number): Intl.NumberFormat {
  const key = `${locale}:${maxFractionDigits}`;
  let fmt = numberFormats.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, { maximumFractionDigits: maxFractionDigits });
    numberFormats.set(key, fmt);
  }
  return fmt;
}

const pluralRules = new Map<Locale, Intl.PluralRules>();

function plural(locale: Locale): Intl.PluralRules {
  let rules = pluralRules.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRules.set(locale, rules);
  }
  return rules;
}

/* -------------------------------------------------------------- interpolation */

const PLACEHOLDER = /\{(\w+)\}/g;

function interpolate(template: string, params: TParams, locale: Locale): string {
  return template.replace(PLACEHOLDER, (match, name: string) => {
    const value = params[name];
    // An unresolved placeholder is left visible on purpose: a missing parameter
    // should be obvious in the UI rather than silently rendering an empty gap.
    if (value === undefined) return match;
    return typeof value === "number" ? numberFormat(locale, 2).format(value) : value;
  });
}

/**
 * Look up a key, choosing a plural form when the dictionary provides one.
 *
 * The exact key wins if it exists, so `"Rivers: {count}"` and a
 * `{ one, other }` pair are both valid dictionary shapes and the DICTIONARY
 * decides which is used — a call site never has to know.
 */
function resolve(
  flat: Record<string, string>,
  key: string,
  params: TParams | undefined,
  locale: Locale,
): string {
  // The exact key must resolve to a STRING to win. A pluralised message is a
  // nested object, and flatten leaves that object reachable under its own path —
  // so `typeof` is what distinguishes "a message" from "a group of forms".
  let raw: string | undefined = typeof flat[key] === "string" ? flat[key] : undefined;
  if (raw === undefined && params !== undefined && typeof params.count === "number") {
    const category = plural(locale).select(params.count);
    const candidate = flat[`${key}.${category}`] ?? flat[`${key}.other`];
    if (typeof candidate === "string") raw = candidate;
  }
  // A missing key renders as the key itself: visible in the UI, never a crash.
  if (raw === undefined) return key;
  return params === undefined ? raw : interpolate(raw, params, locale);
}

/* ------------------------------------------------------------------- provider */

export interface I18nValue {
  /** Translate `key`, substituting `{name}` placeholders from `params`. */
  t: (key: string, params?: TParams) => string;
  locale: Accessor<Locale>;
  setLocale: (locale: Locale) => void;
  locales: Locale[];
  /** Locale-aware number, e.g. 1234.5 → "1,234.5" / "1.234,5". */
  n: (value: number, maxFractionDigits?: number) => string;
  /** Locale-aware percentage from a 0..1 fraction, e.g. 0.256 → "26 %". */
  pct: (fraction: number, maxFractionDigits?: number) => string;
}

const I18nContext = createContext<I18nValue>();

export function I18nProvider(props: ParentProps) {
  const [locale, setLocaleSignal] = createSignal<Locale>(INITIAL_LOCALE);
  // Also apply on mount, not just at module load, so the attribute reflects this
  // provider's state rather than whatever a previous instance left behind.
  onMount(() => applyLang(locale()));

  const setLocale = (next: Locale) => {
    setLocaleSignal(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
    applyLang(next);
  };

  // Re-flattening on a language change is what makes every `t()` consumer
  // re-render reactively, with no page reload.
  const dict = createMemo(
    // `flatten` returns a mapped type keyed by the literal dotted paths; the
    // lookup here is dynamic (and needs plural suffixes), so one cast to a plain
    // record is the honest way to express it.
    () => i18n.flatten(dictionaries[locale()]) as unknown as Record<string, string>,
  );

  const value: I18nValue = {
    t: (key, params) => resolve(dict(), key, params, locale()),
    locale,
    setLocale,
    locales: LOCALES,
    n: (v, digits = 2) => numberFormat(locale(), digits).format(v),
    pct: (fraction, digits = 0) => `${numberFormat(locale(), digits).format(fraction * 100)} %`,
  };

  return <I18nContext.Provider value={value}>{props.children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used within an <I18nProvider>");
  return ctx;
}
