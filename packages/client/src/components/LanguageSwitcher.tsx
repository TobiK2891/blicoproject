import { For } from "solid-js";
import { useI18n } from "../i18n";

export function LanguageSwitcher() {
  const { locale, setLocale, locales, t } = useI18n();
  return (
    // The group label goes through t(): the predecessor hardcoded three
    // aria-labels in English, which is exactly the audience least able to
    // work around it.
    <div class="lang-switcher" role="group" aria-label={t("lang.switcher")}>
      <For each={locales}>
        {(code) => (
          <button
            type="button"
            class={`lang-button${locale() === code ? " active" : ""}`}
            aria-pressed={locale() === code}
            onClick={() => setLocale(code)}
          >
            {code.toUpperCase()}
          </button>
        )}
      </For>
    </div>
  );
}
