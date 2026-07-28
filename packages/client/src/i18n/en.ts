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
    dismiss: "Dismiss",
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
      // Measured tick interval against the nominal 50 ms. Not a frame rate: this window does not
      // composite reliably, so an fps figure would be fiction.
      interval: "{ms} ms per tick",
      behind: "Catching up — {ticks} ticks behind",
      pauseReady: "Pause ready in {seconds} s",
      // The visible half of the relay's drop rule. Without this line a discarded command would look
      // like an ignored click.
      resent: {
        one: "{count} order re-sent — connection slow",
        other: "{count} orders re-sent — connection slow",
      },
    },
    player: {
      // No countdown, on purpose: a seat is never given up, so there is nothing to count down to.
      away: "away",
    },
    minimap: {
      show: "Minimap",
      hide: "Hide map",
    },
    menu: {
      open: "Menu",
      leave: "Leave match",
    },
    desync: {
      title: "Out of sync",
      // The checksum is selectable so a bug report can carry it.
      detail: "Diverged at tick {tick} — server {hash}",
    },
    ended: {
      title: "Match over",
      "server-shutdown": "The server shut down",
      replaced: "The match was replaced",
      "sim-bump": "The game rules changed — this match cannot continue",
    },
    join: {
      noToken: "No resume token for this match in this browser",
      timeout: "The server did not answer",
      "not-found": "No such match",
      "bad-token": "This browser is not entitled to that seat",
      "sim-mismatch": "This version cannot play that match",
      "context-mismatch": "This build derives a different map from those bytes",
      noBiomes: "The map could not be read",
      contextMismatch: "This build derives a different map from those bytes",
    },
    unit: {
      // Plural categories; `t()` picks by `params.count`.
      settlers: {
        one: "{count} settler group",
        other: "{count} settler groups",
      },
      families: {
        one: "{count} family aboard",
        other: "{count} families aboard",
      },
      explorers: {
        one: "{count} explorer",
        other: "{count} explorers",
      },
    },
    selection: {
      empty: "Nothing selected",
      found: "Found settlement",
      centre: "Centre camera",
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
      "no-such-settlement": "That settlement is gone",
      "no-such-building": "That building is gone",
      "unknown-building-kind": "You cannot build that",
      "bad-rotation": "That orientation is not allowed",
      "out-of-settlement-range": "Too far from the settlement",
      "overlaps-building": "Another building is in the way",
      "ground-too-steep": "The ground here is too uneven",
      "not-enough-wood": "Not enough wood",
      "no-idle-family": "No family is free to build it",
      "wrong-unit-kind": "Only settlers can found a settlement",
      "too-many-sites": "Already building as much as you can at once",
      "building-limit": "This settlement cannot hold another building",
      "already-built": "That is already built",
      "core-not-upgradable": "This cannot be upgraded",
      "families-not-housed": "Every family needs a hut of its own first",
      "unknown-zone-kind": "There is no such kind of zone",
      "too-many-rects": "That stroke is too long — paint it in two",
      "rect-too-large": "That area is too big for one stroke",
      "no-zonable-cells": "Nothing here can take that zone",
      "zone-full": "That zone cannot grow any further",
      "too-many-zones": "This settlement has as many zones as it can hold",
      "no-such-family": "That family is gone",
      "unknown-job": "That is not a job you can give out",
      "family-is-building": "That family is busy on a building site",
      "no-such-zone": "That zone is gone",
      "wrong-zone-kind": "That job cannot be done in that zone",
      "no-housing": "Nowhere for another family to live — build a hut",
      "wrong-workplace": "That is not a bakery",
      "not-enough-food": "Not enough food in the warehouse or the camp",
      "not-enough-wool": "Not enough wool",
      "zone-crowded": "That zone is too small for another worker — make it bigger",
    },
    pause: {
      title: "Paused",
      by: "Paused by {name}",
      // Placeholder until a lobby supplies real names.
      player: "Player {slot}",
      canResume: "Press P to resume",
      freeIn: "Anyone may resume in {seconds} s",
      hint: "Orders are not accepted while paused",
      resume: "Resume",
    },
    goods: {
      wood: "Wood",
      grain: "Grain",
      food: "Food",
      wool: "Wool",
    },

    build: {
      title: "Build",
      cost: "{wood} wood",
      hint: "Q and E turn it · click to place · Esc or right click to stop",
      camp: "Camp",
      centre: "Settlement centre",
      hut: "Hut",
      granary: "Granary",
      logStorage: "Log storage",
      warehouse: "Warehouse",
      fishingHut: "Fishing hut",
      shepherdHut: "Shepherd hut",
      collectorHut: "Collector hut",
      bakery: "Bakery",
    },

    settlement: {
      store: "{held} of {capacity} stored",
      families: "Families",
      housed: "{families} of {housing} housed",
      idle: "Without work",
      sites: "Under construction",
      upgrade: "Upgrade to a settlement centre",
      upgradeHint: "Gives up the camp's housing and keeps its store",
      buyFamily: "Raise a family",
      buyFamilyHint: "Costs food and wool, and needs a free place to live",
      buySettlers: "Send out settlers",
      buySettlersHint: "Five families without work, plus the supplies they carry",
      buyExplorer: "Recruit explorer",
      buyExplorerHint: "5 food, 5 wool and one family without work. Walks twice as fast.",
      hungry: {
        one: "{count} family has nothing to eat",
        other: "{count} families have nothing to eat",
      },
    },

    building: {
      state: "Progress",
      hauling: "Waiting for {left} more loads of wood",
      raising: "Going up — {percent}%",
      holds: "Holding",
      residents: "Residents",
      cancel: "Cancel and reclaim the wood",
      demolish: "Demolish",
    },

    zone: {
      title: "Zones",
      hint: "Drag to paint · shift inverts, so shift rubs out · [ and ] resize · Esc to stop",
      radius: "Brush",
      rect: "Rectangle",
      freehand: "Freehand",
      erase: "Rub out",
      // On the eraser button, which lights whenever the next stroke would rub out — so this is where the
      // shift key is explained, there being no badge for it any more.
      eraseHint: "Rub a zone out · hold shift to invert whichever way it is latched",
      cells: { one: "{count} cell", other: "{count} cells" },
      treesLeft: { one: "{count} tree standing", other: "{count} trees standing" },
      planted: "{count} planted",
      // A field is worked in 50-cell parcels, each on its own clock, so it reports all three at once
      // rather than one word for the whole thing.
      crop: "{bare} bare · {growing} growing · {ripe} ripe",
      // The sentence forms are TOOLTIPS. What the row shows is the ratio, because the row has one
      // column for two short facts and the sentence wanted more of it than the crop tally had.
      workers: "{count} working",
      workersOf: "{workers} of {cap} working, settlement-wide",
      workersRatio: "{workers}/{cap}",
      empty: "No zones yet — paint one to give a family somewhere to work",
      foraging: "Foraging",
      deforestation: "Felling",
      reforestation: "Planting",
      fishing: "Fishing",
      agriculture: "Field",
      meadow: "Pasture",
    },

    aim: {
      hint: "Now click what it should work, store to, or move into · Esc to stop",
      ambiguous: "Two zones here — which job?",
    },
    job: {
      title: "Families",
      none: "Without work",
      carried: "Supplies",
      forager: "Forager",
      fisher: "Fisher",
      lumberjack: "Lumberjack",
      forester: "Forester",
      farmer: "Farmer",
      shepherd: "Shepherd",
      transporter: "Transporter",
      baker: "Baker",
      builder: "Builder",
      assign: "Put to work",
      clear: "Take off work",
      building: "Building",
      noZone: "Paint a {zone} zone first",
      pick: "Choose a zone",
      relocate: "Move house",
      storage: "Send its output to…",
      // The store the player named, and the same line warned when that store has no room: the preference
      // falls through to the nearest with space rather than stopping the worker, so the panel has to say so.
      storeTo: "Delivers to the {building}",
      storeFull: "{building} is full — delivering elsewhere",
      groupStalled: { one: "{count} stuck", other: "{count} stuck" },
      groupHungry: { one: "{count} hungry", other: "{count} hungry" },
      homeless: "No house",
      home: "Lives in the {building}",
      hungry: "Hungry",
    },

    stall: {
      none: "",
      noZone: "Its zone is gone",
      storeFull: "Nowhere to put what it makes",
      noTrees: "No trees left to fell",
      noSource: "The store it empties is gone",
      noGoods: "Nothing there worth carrying",
      noHome: "It has nowhere to live",
      ripening: "Waiting for the field to ripen",
      noGrain: "No grain to bake with",
      noWorkplace: "Its bakery is gone",
      noSpace: "Every cell is planted",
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
      turnBuilding: "Turn the building you are placing — Q and E",
      assignWork: "Put a family to work — click its house, then Work, then the ground",
      paintZone: "Paint the zone you have picked — left drag",
      eraseZone: "Rub part of a zone out — latch the rubber, or hold shift while dragging",
      brushSize: "Make the brush bigger or smaller — [ and ]",
      pan: "Pan — W A S D, arrows, or the screen edge",
      zoom: "Zoom — mouse wheel",
      rotate: "Rotate — middle drag",
      resetRotation: "Face north — Home",
      focus: "Centre on your units — Space",
      minimap: "Show or hide the minimap — M",
      help: "This list — F1",
    },
  },

  lobby: {
    title: "Multiplayer",
    yourName: "Your name",
    defaultName: "Blico match",
    lobbyName: "Lobby name",
    join: "Join",
    joinByCode: "Join",
    codePlaceholder: "CODE",
    publicList: "Open lobbies",
    noneOpen: "Nothing open right now",
    host: "Host",
    // Distinct from the "Host" heading: this is the badge beside a player's name.
    isHost: "host",
    fromLibrary: "One of your maps",
    noMaps: "No baked maps yet — make one in the editor, or generate one below",
    generate: "Generate a map",
    generateAndHost: "Generate and host",
    generateHint:
      "The full editor is where maps are designed. This is a seed and a size, for a group that just wants to play.",
    generatedName: "Seed {seed}",
    seed: "Seed",
    reroll: "Reroll",
    size: "Size",
    players: "Players",
    mapLine: "{name} · {spawns} start positions",
    noMap: "No map chosen yet",
    setReady: "Ready",
    unready: "Not ready",
    ready: "ready",
    notReady: "not ready",
    downloading: "downloading…",
    start: "Start match",
    // Deliberately vague about WHICH condition: the panel already shows ready and download state per
    // player, and repeating it in prose would be a second copy that could disagree.
    startBlocked: "Everyone has to be ready and hold the map first",
    leave: "Leave lobby",
    chat: "Chat",
    chatPlaceholder: "Say something…",
    link: {
      connecting: "connecting…",
      open: "connected",
      closed: "offline",
    },
    busy: {
      generating: "Generating the map",
      // From `TransferPhase`.
      cached: "Map already here",
      downloading: "Downloading the map",
      verifying: "Checking the map",
      uploading: "Uploading the map",
      done: "Ready",
    },
    incompatible: {
      transport: "This client speaks a different protocol (server: {server}). Update required.",
      sim: "This client runs different game rules (server: {server}). You can look around, but not play.",
      mapFormat: "This client reads a different map format (server: {server}).",
    },
    error: {
      "already-in-lobby": "You are already in a lobby",
      "not-in-lobby": "You are not in a lobby",
      "not-host": "Only the host can do that",
      "no-map": "Choose a map first",
      "not-ready": "Not everyone is ready",
      "too-many-players": "More players than the map has start positions",
      "unknown-bake": "The server does not have that map",
      "sim-mismatch": "This client cannot start a match",
      "map-format-mismatch": "This client reads a different map format",
      "bad-message": "The server did not understand this client",
      "rate-limited": "Slow down",
      internal: "Something went wrong on the server",
      "join.not-found": "No lobby with that code",
      "join.full": "That lobby is full",
      "join.in-game": "That match has already started",
      "join.already-in-lobby": "Leave your lobby first",
      "lobby.host-left": "The host left",
      "lobby.server-shutdown": "The server shut down",
      "lobby.started": "The match started",
    },
  },

  myGames: {
    resumable: "On the server",
    saved: "Saved in this browser",
    none: "Nothing to resume",
    noneSaved: "No saved matches",
    atTick: "tick {tick}",
    players: {
      one: "{count} player",
      other: "{count} players",
    },
    // The seat is still ours on the server, but the token that proves it is gone from this browser.
    noToken: "no resume token here",
    notListed: "not on the server right now",
    forget: "Forget",
  },
};

// Deliberately NOT `as const`: that would make every value a string LITERAL
// type, and `de.ts` could then only assign the identical English text.
export type Dictionary = typeof en;
