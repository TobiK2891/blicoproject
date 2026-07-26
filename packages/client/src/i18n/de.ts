import type { Dictionary } from "./en";

/**
 * German dictionary. Typed as `Dictionary`, so it cannot drift out of sync with
 * `en.ts` — a missing or misspelled key fails `pnpm typecheck`.
 */
export const de: Dictionary = {
  menu: {
    nav: "Hauptmenü",
    tagline: "Ein zweifelhaftes Strategiespiel",
    version: "v{version} — {tag}",
    versionTag: "früher Stand",
    newGame: "Neues Spiel",
    newGameSub: "Partie eröffnen",
    join: "Beitreten",
    joinSub: "Lobby-Code eingeben",
    myGames: "Meine Spiele",
    myGamesSub: "Gespeicherte Partie fortsetzen",
    editor: "Karteneditor",
    editorSub: "Landschaft erzeugen und formen",
    settings: "Einstellungen",
    settingsSub: "Sprache, Erscheinungsbild und Ton",
  },

  common: {
    back: "Zurück zum Menü",
    workInProgress: "Noch nicht gebaut.",
    notFound: "Seite nicht gefunden",
    cancel: "Abbrechen",
    close: "Schließen",
    reset: "Zurücksetzen",
    apply: "Übernehmen",
  },

  theme: {
    label: "Erscheinungsbild",
    toLight: "Zum hellen Erscheinungsbild wechseln",
    toDark: "Zum dunklen Erscheinungsbild wechseln",
  },

  lang: {
    label: "Sprache",
    switcher: "Sprache",
  },

  music: {
    label: "Hintergrundmusik",
    on: "An",
    off: "Aus",
    mute: "Musik stummschalten",
    unmute: "Musik abspielen",
    volume: "Musiklautstärke",
  },

  sfx: {
    label: "Klangeffekte",
    on: "An",
    off: "Aus",
    volume: "Effektlautstärke",
  },

  settings: {
    title: "Einstellungen",
    more: "Weitere Einstellungen erscheinen hier, sobald das Spiel wächst.",
  },

  editor: {
    rivers: { one: "{count} Fluss", other: "{count} Flüsse" },
    lakes: { one: "{count} See", other: "{count} Seen" },
    spawns: { one: "{count} Startposition", other: "{count} Startpositionen" },
  },
};
