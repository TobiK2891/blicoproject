import { For } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { BLICO_VERSION } from "@blico/shared";
import { useI18n } from "../i18n";
import { MenuButton } from "../components/MenuButton";
import { ThemeToggle } from "../components/ThemeToggle";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { MusicWidget } from "../components/MusicWidget";

interface MenuEntry {
  titleKey: string;
  subtitleKey: string;
  path: string;
}

/**
 * The intended shape of the menu, including the entries whose features come with
 * the multiplayer stage. Those route to `Placeholder`, which says plainly that
 * they are not built yet — a visible honest stub beats a hidden roadmap.
 */
const ENTRIES: MenuEntry[] = [
  { titleKey: "menu.newGame", subtitleKey: "menu.newGameSub", path: "/new" },
  { titleKey: "menu.join", subtitleKey: "menu.joinSub", path: "/join" },
  { titleKey: "menu.myGames", subtitleKey: "menu.myGamesSub", path: "/my-games" },
  { titleKey: "menu.editor", subtitleKey: "menu.editorSub", path: "/editor" },
  { titleKey: "menu.settings", subtitleKey: "menu.settingsSub", path: "/settings" },
];

export function MainMenu() {
  const navigate = useNavigate();
  const { t } = useI18n();

  return (
    <main class="main-menu">
      <div class="main-menu-content">
        <h1 class="title">Blico</h1>
        <p class="subtitle">{t("menu.tagline")}</p>

        <nav class="menu-grid" aria-label={t("menu.nav")}>
          <For each={ENTRIES}>
            {(entry) => (
              <MenuButton
                title={t(entry.titleKey)}
                subtitle={t(entry.subtitleKey)}
                onClick={() => navigate(entry.path)}
              />
            )}
          </For>
        </nav>

        <footer class="menu-footer">
          <span class="muted selectable">
            {t("menu.version", { version: BLICO_VERSION, tag: t("menu.versionTag") })}
          </span>
        </footer>
      </div>

      <div class="corner corner-br">
        <LanguageSwitcher />
        <ThemeToggle />
      </div>
      <div class="corner corner-bl">
        <MusicWidget />
      </div>
    </main>
  );
}
