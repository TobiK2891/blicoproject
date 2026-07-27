import { useNavigate } from "@solidjs/router";
import { useI18n } from "../i18n";
import { ThemeToggle } from "../components/ThemeToggle";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import {
  armMusic,
  musicEnabled,
  musicVolume,
  setMusicEnabled,
  setMusicVolume,
} from "../audio/music";
import {
  armAudio,
  playClick,
  setSfxEnabled,
  setSfxVolume,
  sfxEnabled,
  sfxVolume,
} from "../audio/sound";

/**
 * Theme, language and audio. Sound effects belong here too — the predecessor put
 * its only SFX control on an in-match player panel, where nobody adjusting their
 * audio would think to look.
 */
export function Settings() {
  const { t } = useI18n();
  const navigate = useNavigate();

  return (
    <main class="placeholder">
      <h1>{t("settings.title")}</h1>

      <div class="settings-row">
        <span>{t("theme.label")}</span>
        <ThemeToggle />
      </div>

      <div class="settings-row">
        <span>{t("lang.label")}</span>
        <LanguageSwitcher />
      </div>

      <div class="settings-row">
        <span>{t("music.label")}</span>
        <label class="settings-toggle">
          <input
            type="checkbox"
            checked={musicEnabled()}
            onChange={(e) => {
              armMusic();
              setMusicEnabled(e.currentTarget.checked);
            }}
          />
          <span>{musicEnabled() ? t("music.on") : t("music.off")}</span>
        </label>
      </div>

      <div class="settings-row">
        <span>{t("music.volume")}</span>
        <input
          class="settings-range"
          type="range"
          min="0"
          max="100"
          value={Math.round(musicVolume() * 100)}
          disabled={!musicEnabled()}
          onInput={(e) => {
            armMusic();
            setMusicVolume(Number(e.currentTarget.value) / 100);
          }}
        />
      </div>

      <div class="settings-row">
        <span>{t("sfx.label")}</span>
        <label class="settings-toggle">
          <input
            type="checkbox"
            checked={sfxEnabled()}
            onChange={(e) => {
              armAudio();
              setSfxEnabled(e.currentTarget.checked);
              if (e.currentTarget.checked) playClick();
            }}
          />
          <span>{sfxEnabled() ? t("sfx.on") : t("sfx.off")}</span>
        </label>
      </div>

      <div class="settings-row">
        <span>{t("sfx.volume")}</span>
        <input
          class="settings-range"
          type="range"
          min="0"
          max="100"
          value={Math.round(sfxVolume() * 100)}
          disabled={!sfxEnabled()}
          onInput={(e) => {
            armAudio();
            setSfxVolume(Number(e.currentTarget.value) / 100);
          }}
          // A slider for a sound should make the sound.
          onChange={() => playClick()}
        />
      </div>

      <p class="muted">{t("settings.more")}</p>
      <button type="button" onClick={() => navigate("/")}>
        {t("common.back")}
      </button>
    </main>
  );
}
