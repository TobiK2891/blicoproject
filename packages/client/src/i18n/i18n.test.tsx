import { render } from "@solidjs/testing-library";
import { beforeEach, describe, expect, it } from "vitest";
import { I18nProvider, useI18n, type I18nValue } from ".";

/**
 * Mount the provider and hand the context back, so the tests can call `t()`
 * directly instead of asserting against rendered markup.
 */
function harness(): I18nValue {
  let captured: I18nValue | undefined;
  const Probe = () => {
    captured = useI18n();
    return null;
  };
  render(() => (
    <I18nProvider>
      <Probe />
    </I18nProvider>
  ));
  if (!captured) throw new Error("provider did not run");
  return captured;
}

beforeEach(() => {
  localStorage.clear();
});

describe("lookup", () => {
  it("returns a plain string", () => {
    const { t } = harness();
    expect(t("common.back")).toBe("Back to menu");
  });

  it("returns the key itself when it is missing, rather than throwing", () => {
    const { t } = harness();
    // Visible in the UI, and never a crash — a missing key is a content bug.
    expect(t("nope.not.here")).toBe("nope.not.here");
  });
});

describe("interpolation", () => {
  it("substitutes named placeholders", () => {
    const { t } = harness();
    expect(t("menu.version", { version: "2.0.0", tag: "early build" })).toBe(
      "v2.0.0 — early build",
    );
  });

  it("leaves an unresolved placeholder visible", () => {
    const { t } = harness();
    // Silently rendering an empty gap would hide the mistake.
    expect(t("menu.version", { version: "2.0.0" })).toBe("v2.0.0 — {tag}");
  });

  it("ignores parameters a message does not use", () => {
    const { t } = harness();
    expect(t("common.back", { unused: 5 })).toBe("Back to menu");
  });

  it("formats numeric parameters for the locale", () => {
    const en = harness();
    expect(en.t("editor.rivers", { count: 1234 })).toBe("1,234 rivers");
    en.setLocale("de");
    expect(en.t("editor.rivers", { count: 1234 })).toBe("1.234 Flüsse");
  });
});

describe("pluralisation", () => {
  it("picks the plural category from `count`", () => {
    const { t } = harness();
    expect(t("editor.rivers", { count: 1 })).toBe("1 river");
    expect(t("editor.rivers", { count: 0 })).toBe("0 rivers");
    expect(t("editor.rivers", { count: 7 })).toBe("7 rivers");
  });

  it("applies the target language's own plural rules", () => {
    const i18n = harness();
    i18n.setLocale("de");
    expect(i18n.t("editor.lakes", { count: 1 })).toBe("1 See");
    expect(i18n.t("editor.lakes", { count: 3 })).toBe("3 Seen");
  });

  it("prefers an exact key over plural sub-keys, so the dictionary decides", () => {
    const { t } = harness();
    // `common.back` is a plain string and takes a count without becoming plural.
    expect(t("common.back", { count: 5 })).toBe("Back to menu");
  });
});

describe("locale handling", () => {
  it("switches language reactively and persists the choice", () => {
    const i18n = harness();
    expect(i18n.locale()).toBe("en");
    i18n.setLocale("de");
    expect(i18n.locale()).toBe("de");
    expect(i18n.t("common.back")).toBe("Zurück zum Menü");
    expect(localStorage.getItem("blico-locale")).toBe("de");
  });

  it("keeps <html lang> in step with the active locale", () => {
    const i18n = harness();
    // The attribute is applied at module load, not only on the first manual
    // switch — so it always matches whatever locale is active.
    expect(document.documentElement.getAttribute("lang")).toBe(i18n.locale());
    i18n.setLocale("de");
    expect(document.documentElement.getAttribute("lang")).toBe("de");
    i18n.setLocale("en");
    expect(document.documentElement.getAttribute("lang")).toBe("en");
  });

  it("offers exactly the locales it can translate", () => {
    const { locales } = harness();
    expect(locales).toEqual(["en", "de"]);
  });
});

describe("number helpers", () => {
  it("formats numbers and percentages per locale", () => {
    const i18n = harness();
    expect(i18n.n(1234.5, 1)).toBe("1,234.5");
    expect(i18n.pct(0.256)).toBe("26 %");
    i18n.setLocale("de");
    expect(i18n.n(1234.5, 1)).toBe("1.234,5");
  });

  it("honours the requested precision", () => {
    const { n } = harness();
    expect(n(3.14159, 0)).toBe("3");
    expect(n(3.14159, 3)).toBe("3.142");
  });
});
