import type { GameId } from "./game/engine.mjs";

export const ARCADE_META: Record<GameId, { name: string; tag: string; touch: string; keys: string; color: string; lore: string }> = {
  runner: {
    name: "Void Runner",
    tag: "Dash the debris lanes. Grab signal shards.",
    touch: "Tap left/right side to swap lanes. Swipe up to jump low debris. Swipe down to dash through anything.",
    keys: "← → or A D swap lanes · ↑ W Space jump · ↓ S Shift dash",
    color: "#ff148c",
    lore: "The beacon is behind the debris field. Run it.",
  },
  catcher: {
    name: "Signal Catcher",
    tag: "Catch clean signals. Dodge the corrupted ones.",
    touch: "Drag anywhere with one thumb. Your Unknown follows the drag, not your finger, so you can always see it.",
    keys: "Mouse moves your Unknown · or arrow keys / WASD",
    color: "#1f9d64",
    lore: "Green is the message. Magenta is the static. Three shields.",
  },
  stack: {
    name: "Unknown Stack",
    tag: "Drop blocks. Build the beacon. Perfects chain.",
    touch: "Tap anywhere to drop the sliding block. Overhang gets sliced off. The fuse drops it for you if you wait.",
    keys: "Space / Enter / click to drop",
    color: "#ffd24a",
    lore: "Every floor sends the signal further. Stack true.",
  },
  pilot: {
    name: "Wormhole Pilot",
    tag: "Tap to thrust through shifting wormhole gates.",
    touch: "Tap anywhere to thrust. Gravity pulls you down. Gates start drifting after the warm-up.",
    keys: "Space / ↑ / W / click to thrust",
    color: "#c9b6ff",
    lore: "Short, brutal runs. Thread the gates.",
  },
  orbit: {
    name: "Orbit Hop",
    tag: "Orbit a planet. Tap to launch to the next one.",
    touch: "Tap anywhere to launch along your orbit line. Planets shrink and spin faster as you climb. The fuse launches you if you wait.",
    keys: "Space / Enter / click to launch",
    color: "#7dffc3",
    lore: "Hop world to world toward the beacon.",
  },
  beam: {
    name: "Beam Drop",
    tag: "Beam up the wanted Unknown. Skip the decoys.",
    touch: "Tap anywhere to fire the tractor beam straight down. Grab the glowing Unknown shown up top; decoys cost a shield.",
    keys: "Space / Enter / click to beam",
    color: "#ff9f1c",
    lore: "One of them is the real signal. Pick it out.",
  },
  flip: {
    name: "Gravity Flip",
    tag: "Flip between floor and ceiling. Dodge the spikes.",
    touch: "Tap anywhere to flip gravity. Spikes sit on the floor or the ceiling; be on the other side when they pass.",
    keys: "Space / Enter / click to flip",
    color: "#4ad8ff",
    lore: "Up is down in the wormhole. Keep flipping.",
  },
};

export const BOARD_NAMES = ["0xVoid.ape", "pixelmonk", "signalqueen", "unknown_42", "apefren", "glyphrider"];
export const SAMPLE_BOARDS: Record<GameId, number[]> = {
  runner: [3820, 2960, 2410, 1880, 1350, 920],
  catcher: [6120, 4870, 3550, 2600, 1710, 980],
  stack: [5200, 4100, 3050, 2100, 1350, 760],
  pilot: [88, 71, 58, 46, 33, 21],
  orbit: [74, 60, 47, 36, 25, 15],
  beam: [2650, 2100, 1600, 1150, 780, 420],
  flip: [2900, 2300, 1750, 1200, 820, 450],
};

const BEST_KEY = "unknowns.arcade.best.v1";
export function loadBests(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(BEST_KEY) || "{}") || {};
  } catch {
    return {};
  }
}
export function saveBest(game: string, score: number) {
  const b = loadBests();
  if (score > (b[game] || 0)) {
    b[game] = score;
    localStorage.setItem(BEST_KEY, JSON.stringify(b));
  }
}
