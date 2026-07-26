import { useI18n } from "../i18n";
import { armMusic, musicEnabled, setMusicEnabled } from "../audio/music";

/**
 * Background-music toggle in the screen corner. Clicking also arms the audio
 * context, since browsers gate audio behind a user gesture. Volume lives in
 * Settings.
 */
export function MusicWidget() {
  const { t } = useI18n();
  const on = () => musicEnabled();
  const label = () => (on() ? t("music.mute") : t("music.unmute"));
  return (
    <button
      type="button"
      class="icon-button"
      title={label()}
      aria-label={label()}
      aria-pressed={on()}
      onClick={() => {
        armMusic();
        setMusicEnabled(!on());
      }}
    >
      <span aria-hidden="true">{on() ? "♪" : "♪̸"}</span>
    </button>
  );
}
