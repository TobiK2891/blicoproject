import { useNavigate } from "@solidjs/router";
import { useI18n } from "../i18n";

export interface PlaceholderProps {
  /** i18n key for the page heading. */
  titleKey: string;
}

/** Stands behind a menu entry whose feature has not been built yet. */
export function Placeholder(props: PlaceholderProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <main class="placeholder">
      <h1>{t(props.titleKey)}</h1>
      <p class="muted">{t("common.workInProgress")}</p>
      <button type="button" onClick={() => navigate("/")}>
        {t("common.back")}
      </button>
    </main>
  );
}
