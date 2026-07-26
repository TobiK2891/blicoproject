/**
 * English dictionary. This file is the SOURCE OF TRUTH for the key set: it
 * exports `Dictionary`, and `de.ts` is declared as that type, so a missing or
 * misspelled German key is a compile error rather than a runtime fallback.
 *
 * Conventions:
 *  - `{placeholder}` slots are substituted by `t(key, params)`.
 *  - A message that varies with a count is an object of Intl plural categories
 *    (`one` / `other` for en and de); `t()` picks the right one from `count`.
 */
export const en = {
  menu: {
    nav: "Main menu",
    tagline: "A questionable strategy game",
    version: "v{version} — {tag}",
    versionTag: "early build",
    newGame: "New Game",
    newGameSub: "Host a match",
    join: "Join Game",
    joinSub: "Enter a lobby code",
    myGames: "My Games",
    myGamesSub: "Resume a saved match",
    editor: "Map Creator",
    editorSub: "Generate and sculpt a landscape",
    settings: "Settings",
    settingsSub: "Language, theme and audio",
  },

  common: {
    back: "Back to menu",
    workInProgress: "Not built yet.",
    notFound: "Page not found",
    cancel: "Cancel",
    close: "Close",
    reset: "Reset",
    apply: "Apply",
  },

  theme: {
    label: "Theme",
    toLight: "Switch to light theme",
    toDark: "Switch to dark theme",
  },

  lang: {
    label: "Language",
    switcher: "Language",
  },

  music: {
    label: "Background music",
    on: "On",
    off: "Off",
    mute: "Mute music",
    unmute: "Play music",
    volume: "Music volume",
  },

  sfx: {
    label: "Sound effects",
    on: "On",
    off: "Off",
    volume: "Effects volume",
  },

  settings: {
    title: "Settings",
    more: "More settings will appear here as the game grows.",
  },

  editor: {
    // Count-dependent messages are objects of Intl plural categories; `t()`
    // picks the form from `params.count`.
    rivers: { one: "{count} river", other: "{count} rivers" },
    lakes: { one: "{count} lake", other: "{count} lakes" },
    spawns: { one: "{count} start position", other: "{count} start positions" },
  },
};

// Deliberately NOT `as const`: that would make every value a string LITERAL
// type, and `de.ts` could then only assign the identical English text.
export type Dictionary = typeof en;
