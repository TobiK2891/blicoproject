import { useTheme, toggleTheme } from "../theme/theme";
import { useI18n } from "../i18n";

export function ThemeToggle() {
  const theme = useTheme();
  const { t } = useI18n();
  const label = () => (theme() === "dark" ? t("theme.toLight") : t("theme.toDark"));
  return (
    <button
      type="button"
      class="icon-button"
      title={label()}
      aria-label={label()}
      onClick={() => toggleTheme()}
    >
      <span aria-hidden="true">{theme() === "dark" ? "☀" : "☾"}</span>
    </button>
  );
}
