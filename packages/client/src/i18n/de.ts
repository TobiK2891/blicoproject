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

    mapName: "Kartenname",
    working: "Arbeitet …",
    noMap: "Noch keine Karte erzeugt.",

    generator: "Generator",
    seed: "Seed",
    reroll: "Neu würfeln",
    generate: "Erzeugen",

    shape: "Form",
    waterLine: "Meeresspiegel",
    continentScale: "Landmassen-Größe",
    mountainous: "Gebirgigkeit",
    reliefHeight: "Reliefhöhe",
    roughness: "Rauheit",
    warp: "Verzerrung",
    borderFalloff: "Ozeanrand",

    erosion: "Erosion",
    erosionEnabled: "Hydraulische Erosion rechnen",
    erosionIntensity: "Stärke",
    erosionRadius: "Radius",

    hydrology: "Wasser",
    riverDensity: "Flussdichte",
    moistureReach: "Feuchte-Reichweite",

    biomes: "Biome",
    forestMoisture: "Wald-Schwelle",
    desertMoisture: "Wüsten-Schwelle",
    marshChance: "Sumpf-Anteil",
    snowLine: "Schneegrenze",
    vegetationDensity: "Vegetationsdichte",

    spawnSection: "Startpositionen",
    playerCount: "Spieler",
    minSeparation: "Mindestabstand",
    respawn: "Neu vorschlagen",
    separationRelaxed: "Nur {used} m auseinander — {wanted} m passten auf dieser Karte nicht.",
    spawnDetail: "Bauland {buildable} % · Wald {forest} % · Fels {rock} % · Wasser {water} %",

    tools: "Werkzeuge",
    tool: {
      look: "Ansehen",
      height: "Formen",
      biome: "Biom malen",
      density: "Dichte malen",
      spawn: "Startpositionen",
    },
    brushRadius: "Pinselradius",
    brushStrength: "Stärke",
    brushHint: "Strg halten und scrollen ändert die Pinselgröße.",
    paintDensity: "Zieldichte",
    height: {
      raise: "Anheben",
      lower: "Absenken",
      smooth: "Glätten",
      flatten: "Planieren",
    },
    biome: {
      water: "Wasser",
      beach: "Strand",
      grass: "Wiese",
      forest: "Wald",
      rock: "Fels",
      snow: "Schnee",
      marsh: "Sumpf",
      desert: "Wüste",
    },
    density: {
      treeDensity: "Bäume",
      rockDensity: "Felsen",
    },
    undo: "Rückgängig",
    redo: "Wiederholen",
    clearEdits: "Änderungen verwerfen",

    view: "Ansicht",
    topDown: "Draufsicht",
    overlay: {
      terrain: "Gelände",
      elevation: "Höhe",
      slope: "Neigung",
      moisture: "Feuchte",
      flow: "Wasserführung",
      biome: "Biome",
      vegetation: "Vegetation",
      walkable: "Begehbarkeit",
    },
    quality: {
      auto: "Automatisch",
      low: "Niedrig",
      med: "Mittel",
      high: "Hoch",
    },

    report: "Auswertung",
    statRivers: "Flüsse",
    statLakes: "Seen",
    statWalkable: "Begehbar",
    statPeak: "Höchster Punkt",
    statSpawns: "Startpositionen",
    statRebuilding: "Baut Chunks neu",
    statTime: "Letzter Lauf",
    droplets: "Tropfen",

    files: "Datei",
    save: "Speichern",
    load: "Laden",
    bake: "Baken",

    stage: {
      base: "Landmasse formen",
      erosion: "Erosion rechnen",
      sculpt: "Änderungen anwenden",
      hydrology: "Wasser routen",
      biomes: "Biome klassifizieren",
      navigation: "Begehbarkeit prüfen",
      spawns: "Startpositionen setzen",
    },
  },

  match: {
    loading: {
      title: "Partie wird vorbereitet",
      generating: "Karte wird gebaut",
      baking: "Karte wird versiegelt",
      deriving: "Karte wird gelesen",
      ready: "Bereit",
      failed: "Die Partie konnte nicht vorbereitet werden",
    },
    status: {
      tick: "Tick",
      generated: "in {ms} ms erzeugt",
      derived: "in {ms} ms abgeleitet",
      bakeSize: "{kib} KiB",
    },
    unit: {
      settlers: {
        one: "{count} Siedlergruppe",
        other: "{count} Siedlergruppen",
      },
    },
    selection: {
      empty: "Nichts ausgewählt",
      order: {
        idle: "hält Position",
        moving: "unterwegs",
      },
    },
    reject: {
      "no-such-unit": "Diese Einheit existiert nicht mehr",
      "not-owner": "Nicht deine Einheit",
      "not-controlled": "Du steuerst diesen Spieler nicht",
      "out-of-bounds": "Das liegt außerhalb der Karte",
      "no-standing-room": "Dort ist kein Platz zum Stehen",
      "path-budget": "Zu viele Befehle gleichzeitig — nochmal versuchen",
      "no-path": "Kein Weg dorthin",
      "empty-selection": "Nichts ausgewählt",
      "too-many-units": "Zu viele Einheiten in einem Befehl",
    },
    pause: {
      title: "Pausiert",
      by: "Pausiert von {name}",
      player: "Spieler {slot}",
      canResume: "P drücken, um fortzusetzen",
      freeIn: "In {seconds} s darf jeder fortsetzen",
      hint: "Während der Pause werden keine Befehle angenommen",
    },
    keys: {
      title: "Steuerung",
      pause: "Pausieren oder fortsetzen — P",
      select: "Auswählen — Linksklick",
      marquee: "Mehrere auswählen — links ziehen",
      addToSelection: "Hinzufügen oder entfernen — Umschalt und Linksklick",
      selectAll: "Alle eigenen Einheiten — Strg und A",
      clearSelection: "Auswahl leeren — Esc",
      order: "Bewegen — Rechtsklick",
      queueOrder: "Bewegung anhängen — Umschalt und Rechtsklick",
      pan: "Schwenken — W A S D, Pfeiltasten oder Bildschirmrand",
      zoom: "Zoomen — Mausrad",
      rotate: "Drehen — mittlere Maustaste ziehen",
      resetRotation: "Nach Norden ausrichten — Home",
      focus: "Auf eigene Einheiten zentrieren — Leertaste",
    },
  },
};
