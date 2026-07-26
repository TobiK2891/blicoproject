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

    mapName: "Map name",
    working: "Working…",
    noMap: "No map generated yet.",

    generator: "Generator",
    seed: "Seed",
    reroll: "Reroll",
    generate: "Generate",

    shape: "Shape",
    waterLine: "Waterline",
    continentScale: "Landmass scale",
    mountainous: "Mountainousness",
    reliefHeight: "Relief height",
    roughness: "Roughness",
    warp: "Warping",
    borderFalloff: "Ocean border",

    erosion: "Erosion",
    erosionEnabled: "Run hydraulic erosion",
    erosionIntensity: "Intensity",
    erosionRadius: "Radius",

    hydrology: "Water",
    riverDensity: "River density",
    moistureReach: "Moisture reach",

    biomes: "Biomes",
    forestMoisture: "Forest threshold",
    desertMoisture: "Desert threshold",
    marshChance: "Wetland share",
    snowLine: "Snow line",
    vegetationDensity: "Vegetation density",

    spawnSection: "Start positions",
    playerCount: "Players",
    minSeparation: "Minimum separation",
    respawn: "Propose again",
    separationRelaxed: "Only {used} m apart — {wanted} m did not fit on this map.",
    spawnDetail: "build {buildable}% · forest {forest}% · rock {rock}% · water {water}%",

    tools: "Tools",
    tool: {
      look: "Look",
      height: "Sculpt",
      biome: "Paint biome",
      density: "Paint density",
      spawn: "Start positions",
    },
    brushRadius: "Brush radius",
    brushStrength: "Strength",
    brushHint: "Hold Ctrl and scroll to resize the brush.",
    paintDensity: "Target density",
    height: {
      raise: "Raise",
      lower: "Lower",
      smooth: "Smooth",
      flatten: "Flatten",
    },
    biome: {
      water: "Water",
      beach: "Beach",
      grass: "Grass",
      forest: "Forest",
      rock: "Rock",
      snow: "Snow",
      marsh: "Marsh",
      desert: "Desert",
    },
    density: {
      treeDensity: "Trees",
      rockDensity: "Rocks",
    },
    undo: "Undo",
    redo: "Redo",
    clearEdits: "Discard edits",

    view: "View",
    topDown: "Top-down view",
    overlay: {
      terrain: "Terrain",
      elevation: "Elevation",
      slope: "Slope",
      moisture: "Moisture",
      flow: "Water flow",
      biome: "Biomes",
      vegetation: "Vegetation",
      walkable: "Passability",
    },
    quality: {
      auto: "Auto",
      low: "Low",
      med: "Medium",
      high: "High",
    },

    report: "Report",
    statRivers: "Rivers",
    statLakes: "Lakes",
    statWalkable: "Walkable",
    statPeak: "Highest point",
    statSpawns: "Start positions",
    statRebuilding: "Rebuilding chunks",
    statTime: "Last run",
    droplets: "droplets",

    files: "File",
    save: "Save",
    load: "Load",
    bake: "Bake",

    stage: {
      base: "Shaping the landmass",
      erosion: "Running erosion",
      sculpt: "Applying edits",
      hydrology: "Routing water",
      biomes: "Classifying biomes",
      navigation: "Checking passability",
      spawns: "Placing start positions",
    },
  },

  // In-match strings. Deliberately its own namespace rather than reusing
  // `editor.stage.*`: those are author-flavoured ("Placing start positions"), and a
  // player waiting to join wants to be told what is happening to THEIR match.
  match: {
    loading: {
      title: "Preparing the match",
      generating: "Building the map",
      baking: "Sealing the map",
      // The honest name for it: every peer derives water, biomes and passability
      // from the same bytes, independently.
      deriving: "Reading the map",
      ready: "Ready",
      failed: "The match could not be prepared",
    },
    status: {
      tick: "Tick",
      generated: "generated in {ms} ms",
      derived: "derived in {ms} ms",
      bakeSize: "{kib} KiB",
    },
    unit: {
      // Plural categories; `t()` picks by `params.count`.
      settlers: {
        one: "{count} settler group",
        other: "{count} settler groups",
      },
    },
    selection: {
      empty: "Nothing selected",
      found: "Found settlement",
      order: {
        idle: "holding position",
        // ONE key, not "Moving to " stitched to a coordinate at the call site: German
        // inflects for case and gender, and a translator who only sees fragments cannot
        // produce a correct sentence (ADR 0017).
        moving: "on the move",
      },
    },
    reject: {
      "no-such-unit": "That unit is gone",
      "not-owner": "Not your unit",
      "not-controlled": "You are not in control of this player",
      "out-of-bounds": "That is off the map",
      "no-standing-room": "Nowhere to stand there",
      "path-budget": "Too many orders at once — try again",
      "no-path": "No way through",
      "empty-selection": "Nothing selected",
      "too-many-units": "Too many units in one order",
      paused: "The match is paused",
      "not-paused": "The match is not paused",
      "already-paused": "Already paused",
      "pause-cooldown": "You paused recently — wait before pausing again",
      "pause-too-recent": "Only the player who paused can resume yet",
      "must-stand-still": "The group has to stop before it can settle",
      "too-close-to-settlement": "Too close to another settlement",
      "settlement-limit": "You cannot found another settlement",
      "settlement-budget": "One settlement at a time — try again",
      "unsuitable-ground": "The ground here will not do",
    },
    pause: {
      title: "Paused",
      by: "Paused by {name}",
      // Placeholder until a lobby supplies real names.
      player: "Player {slot}",
      canResume: "Press P to resume",
      freeIn: "Anyone may resume in {seconds} s",
      hint: "Orders are not accepted while paused",
    },
    keys: {
      title: "Controls",
      pause: "Pause or resume — P",
      select: "Select — left click",
      marquee: "Select several — left drag",
      addToSelection: "Add or remove — shift and left click",
      selectAll: "Select all your units — Ctrl and A",
      clearSelection: "Clear selection — Esc",
      order: "Move — right click",
      queueOrder: "Queue a move — shift and right click",
      found: "Found a settlement — B",
      pan: "Pan — W A S D, arrows, or the screen edge",
      zoom: "Zoom — mouse wheel",
      rotate: "Rotate — middle drag",
      resetRotation: "Face north — Home",
      focus: "Centre on your units — Space",
    },
  },
};

// Deliberately NOT `as const`: that would make every value a string LITERAL
// type, and `de.ts` could then only assign the identical English text.
export type Dictionary = typeof en;
