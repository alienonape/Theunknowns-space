let ctx: AudioContext | null = null;
/** Read-only audio telemetry (tests / debugging): per-track start counts and the running sequencer position. */
export const audioDebug = {
  gameStarts: {} as Record<string, number>, gameStops: 0, track: "", steps: 0, songTime: 0, ctxTime: 0, resumes: 0,
  /** floor / street theme (one singleton bed): how many times it was built / torn down, and its song position */
  floorStarts: 0, floorStops: 0, floorSteps: 0, floorTime: 0, ctxState: "none" as string, unlocked: false, presence: "off" as string, everRan: false, floorLoop: 0,
  /** lamp buzz gains (distance gated) */
  lamp: [] as number[],
  /** page-lifecycle recover (tab hide / iOS interrupt) */
  recovers: 0, hidden: false, floorPlayStarts: 0, worldRebuilds: 0, watchdog: 0,
};
if (typeof window !== "undefined") (window as unknown as { __arcadeAudio?: typeof audioDebug }).__arcadeAudio = audioDebug;
export let arcadeMuted = false;
export function setArcadeMuted(m: boolean) {
  if (m === arcadeMuted) return; // idempotent: re-renders must not re-ramp the mix
  arcadeMuted = m;
  const t = ac()?.currentTime || 0;
  // keep beds alive but silent when muted so unmute resumes seamlessly
  applyPresenceGains(t, true);
  if (gameBed) gameBed.gain.gain.setTargetAtTime(m ? 0 : 1, t, 0.05);
  if (gameFxGain) gameFxGain.gain.setTargetAtTime(m || !gameFxOn ? 0 : 1, t, 0.05);
  muteWorldFx(m);
}
/** Set by the capture-phase gesture listener on the first activation-triggering event
 *  (touchend / pointerup / click / keydown / mouse pointerdown). */
let gestureSeen = false;
/**
 * The ONE AudioContext. Nov 10 fix: it is no longer created on page load. A context created outside a
 * user gesture (old code: on mount via startAmbient + every frame via updateArcadeSpatial) can stay
 * silent on iOS Safari / in-app WKWebViews (X, Telegram) even after resume() in a later tap — the landing
 * stayed quiet until Walk In. Now the context is created synchronously INSIDE the first touchend / click,
 * so it is born unlocked; nothing calls resume() 60x a second before that.
 */
/** True while the tab is in the background — do not resume or unmute until recover. */
let pageHidden = false;
/** After a hide / iOS interrupt, looping sources may have died and must be rebuilt once. */
let needsLoopRebuild = false;
/** True while we intentionally stop sources to replace them — onended must not re-arm rebuild. */
let replacingLoops = false;
/** Allows ac() to call resume() even if visibilityState is still briefly "hidden" (iOS gesture fallback). */
let resumeAllowed = true;
type WorldSnapshot = {
  ufos: { x: number; y: number; z: number; state: string }[];
  cows: { x: number; y: number; z: number; visible: boolean; state: string }[];
};
let lastPose: { px: number; pz: number; py: number; yaw: number; world?: WorldSnapshot } = { px: 0, pz: 0, py: 1.6, yaw: 0 };
let playingMedia: HTMLMediaElement[] = [];

function pageIsHidden() {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function ac(): AudioContext | null {
  try {
    if (!ctx) {
      if (!gestureSeen || typeof window === "undefined") return null;
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      ctx = new AC!();
      const a = ctx;
      a.onstatechange = () => {
        if (a.state === "running") audioDebug.everRan = true;
        notifyUnlock();
        // iOS "interrupted" (share sheet, X app, call, switch-app) — mark loops stale and recover once visible
        if (a.state !== "running" && a.state !== "closed") {
          needsLoopRebuild = audioDebug.everRan || needsLoopRebuild;
          if (!pageIsHidden() && audioDebug.everRan) void recoverArcadeAudio();
        } else if (a.state === "running" && (recoverOwed || pageHidden) && !pageIsHidden()) {
          // Nov 12 fix: the context came back on its own (iOS interruption ended) after a recover that could not
          // finish: rebuild loops / restore gains now instead of waiting for a tap.
          void recoverArcadeAudio();
        }
      };
    }
    if (ctx.state !== "running" && ctx.state !== "closed" && (resumeAllowed || !pageIsHidden())) {
      audioDebug.resumes += 1;
      ctx.resume().catch(() => undefined);
    }
    audioDebug.ctxState = ctx.state;
    return ctx;
  } catch {
    return null;
  }
}

/* ---------------- first-gesture unlock (landing page) ---------------- */
type UnlockListener = (running: boolean) => void;
const unlockListeners = new Set<UnlockListener>();
let unlockInstalled = false;
function notifyUnlock() {
  const running = ctx?.state === "running";
  audioDebug.unlocked = running;
  if (ctx) audioDebug.ctxState = ctx.state;
  unlockListeners.forEach((f) => f(running));
}
/** True once the AudioContext is actually producing sound (a user gesture has unlocked it). */
export function audioRunning() {
  return ctx?.state === "running";
}
/** Subscribe to unlock/suspend changes (landing "tap for sound" chip). Returns unsubscribe. */
export function onAudioUnlock(f: UnlockListener) {
  unlockListeners.add(f);
  return () => {
    unlockListeners.delete(f);
  };
}
/**
 * Browsers block autoplay, so the landing soundscape is built immediately but stays silent until the
 * FIRST user gesture anywhere on the page (pointer, touch, key). Activation-triggering events differ
 * per browser (iOS: touchend / pointerup; Android Chrome: pointerup; desktop: pointerdown / mousedown /
 * keydown), so we listen to all of them in the capture phase on window (before any React handler can
 * stopPropagation) and call resume() synchronously inside the event.
 *
 * Nov 10 fix: the listeners used to be REMOVED once the context first ran. After an iOS interruption
 * (share sheet, X app / new tab, phone call, lock screen) the context goes "interrupted"/"suspended",
 * and nothing re-armed the unlock unless a visibilitychange happened — the music sat silent and then
 * "restarted" on some later tap. The listeners now stay installed for the life of the page (each one is
 * a cheap no-op while the context is running) and a statechange also tries to resume. Safe to call many
 * times (installs once).
 */
const GESTURE_EVENTS = ["pointerdown", "pointerup", "touchstart", "touchend", "mousedown", "click", "keydown"] as const;
export function installGestureUnlock() {
  if (unlockInstalled || typeof window === "undefined") return;
  unlockInstalled = true;
  const kick = (e: Event) => {
    const pt = (e as PointerEvent).pointerType;
    const activation = e.type === "touchend" || e.type === "click" || e.type === "keydown" || e.type === "mousedown" || (e.type === "pointerup" && pt !== "mouse") || (e.type === "pointerdown" && pt === "mouse");
    if (activation) gestureSeen = true;
    if (ctx && ctx.state === "running" && !recoverOwed && !(pageHidden && !pageIsHidden())) return;
    if (!ctx && !activation) return; // never create the context in touchstart / touch pointerdown (not a gesture on iOS)
    const created = !ctx;
    const a = ac(); // creates (inside the gesture) or resume()s synchronously inside the gesture
    if (!a) return;
    // iOS: a 1-sample silent buffer started inside the gesture fully unlocks output
    try {
      const b = a.createBuffer(1, 1, a.sampleRate);
      const s = a.createBufferSource();
      s.buffer = b;
      s.connect(a.destination);
      s.start(0);
    } catch {
      /* */
    }
    a.resume().then(notifyUnlock).catch(() => undefined);
    // the soundscape the page asked for before sound was allowed (landing = "outside") starts now
    if (presence !== "off") {
      ensureBus(a);
      if (created) applyPresenceGains(a.currentTime, true);
      startAmbient();
    }
    // a cabinet opened before sound was allowed: its track starts now (once; startGameMusic is idempotent)
    if (wantedGame && !gameBed) startGameMusic(wantedGame);
    notifyUnlock();
    // iOS fallback: the first touch after returning from another app fully recovers loops, not just resume()
    if (audioDebug.everRan || presence !== "off") void recoverArcadeAudio({ gesture: true });
  };
  GESTURE_EVENTS.forEach((e) => window.addEventListener(e, kick, { capture: true, passive: true }));
  installAudioLifecycle();
}
function tone(freq: number, dur: number, type: OscillatorType = "square", vol = 0.06, slide = 0) {
  if (arcadeMuted) return;
  const a = ac();
  if (!a) return;
  const t = a.currentTime;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  g.connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}
export const sfx = {
  unlock: () => ac(),
  coin: (n = 0) => { tone(660 + Math.min(n, 12) * 40, 0.07); setTimeout(() => tone(990 + Math.min(n, 12) * 40, 0.08), 50); },
  jump: () => tone(300, 0.12, "square", 0.05, 400),
  dash: () => tone(180, 0.15, "sawtooth", 0.05, 500),
  close: () => tone(1200, 0.05, "triangle", 0.05),
  perfect: (n = 0) => { tone(523 + n * 30, 0.06); setTimeout(() => tone(784 + n * 30, 0.06), 60); setTimeout(() => tone(1046 + n * 30, 0.1), 120); },
  place: () => tone(220, 0.06, "square", 0.05),
  hit: () => tone(120, 0.25, "sawtooth", 0.08, -60),
  die: () => { tone(400, 0.5, "sawtooth", 0.08, -340); },
  thrust: () => tone(140, 0.05, "triangle", 0.04, 60),
  gate: (n = 0) => tone(500 + Math.min(n, 15) * 25, 0.06, "square", 0.045),
  revive: () => { [392, 523, 659, 784].forEach((f, i) => setTimeout(() => tone(f, 0.09), i * 70)); },
  tick: () => tone(880, 0.03, "square", 0.03),
};

/** In-cabinet game FX. Silent unless a run is in progress; stopped on exit. */
let gameFxOn = false;
let gameFxGain: GainNode | null = null;
const gameFxTimers: number[] = [];
function clearGameFxTimers() {
  for (const id of gameFxTimers) window.clearTimeout(id);
  gameFxTimers.length = 0;
}
function ensureGameFx(a: AudioContext) {
  if (gameFxGain) return;
  gameFxGain = a.createGain();
  gameFxGain.gain.value = 0;
  gameFxGain.connect(a.destination);
}
function setGameFx(on: boolean) {
  gameFxOn = on;
  if (!on) clearGameFxTimers();
  const a = ac();
  if (!a) return;
  ensureGameFx(a);
  const t = a.currentTime;
  gameFxGain!.gain.cancelScheduledValues(t);
  gameFxGain!.gain.setTargetAtTime(on && !arcadeMuted ? 1 : 0, t, on ? 0.04 : 0.02);
}
function laterGame(ms: number, fn: () => void) {
  const id = window.setTimeout(() => {
    const i = gameFxTimers.indexOf(id);
    if (i >= 0) gameFxTimers.splice(i, 1);
    if (gameFxOn && !arcadeMuted) fn();
  }, ms);
  gameFxTimers.push(id);
}
function gameTone(freq: number, dur: number, type: OscillatorType = "square", vol = 0.06, slide = 0) {
  if (!gameFxOn || arcadeMuted) return;
  const a = ac();
  if (!a) return;
  ensureGameFx(a);
  const t = a.currentTime;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  g.connect(gameFxGain!);
  o.start(t);
  o.stop(t + dur + 0.02);
}
export const gameSfx = {
  unlock: () => ac(),
  coin: (n = 0) => { gameTone(660 + Math.min(n, 12) * 40, 0.07); laterGame(50, () => gameTone(990 + Math.min(n, 12) * 40, 0.08)); },
  jump: () => gameTone(300, 0.12, "square", 0.05, 400),
  dash: () => gameTone(180, 0.15, "sawtooth", 0.05, 500),
  close: () => gameTone(1200, 0.05, "triangle", 0.05),
  perfect: (n = 0) => { gameTone(523 + n * 30, 0.06); laterGame(60, () => gameTone(784 + n * 30, 0.06)); laterGame(120, () => gameTone(1046 + n * 30, 0.1)); },
  place: () => gameTone(220, 0.06, "square", 0.05),
  hit: () => gameTone(120, 0.25, "sawtooth", 0.08, -60),
  die: () => { gameTone(400, 0.5, "sawtooth", 0.08, -340); },
  thrust: () => gameTone(140, 0.05, "triangle", 0.04, 60),
  gate: (n = 0) => gameTone(500 + Math.min(n, 15) * 25, 0.06, "square", 0.045),
  revive: () => { [392, 523, 659, 784].forEach((f, i) => laterGame(i * 70, () => gameTone(f, 0.09))); },
  tick: () => gameTone(880, 0.03, "square", 0.03),
  /** TICKET! stinger (Nov 12): punchy rising arp + bright double hit, ~0.6 s, on the game FX bus (never the music). */
  ticket: () => {
    gameTone(392, 0.08, "square", 0.07, 200);
    [523, 659, 784, 1046].forEach((f, i) => laterGame(60 + i * 55, () => gameTone(f, 0.07, "square", 0.065)));
    laterGame(300, () => { gameTone(1568, 0.16, "square", 0.06); gameTone(1046, 0.22, "triangle", 0.07); });
    laterGame(470, () => { gameTone(2093, 0.18, "triangle", 0.05, -400); gameTone(1318, 0.24, "square", 0.045); });
  },
};

/* ---------------- walk-in hype layer: coin insert, attract (event SFX only) ---------------- */
function noise(dur: number, vol = 0.05, freq = 3000, q = 6, delay = 0) {
  if (arcadeMuted) return;
  const a = ac();
  if (!a) return;
  const t = a.currentTime + delay;
  const len = Math.max(1, Math.floor(a.sampleRate * dur));
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i += 1) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = a.createBufferSource();
  src.buffer = buf;
  const f = a.createBiquadFilter();
  f.type = "bandpass";
  f.frequency.value = freq;
  f.Q.value = q;
  const g = a.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f);
  f.connect(g);
  g.connect(a.destination);
  src.start(t);
}
const later = (ms: number, fn: () => void) => setTimeout(fn, ms);

export const hype = {
  /** coin falls in: metallic clink, short roll down the chute, thunk, then credit chime */
  coinInsert: () => {
    noise(0.09, 0.09, 5200, 12);
    tone(2400, 0.06, "triangle", 0.035);
    later(140, () => { noise(0.05, 0.06, 4200, 10); tone(1900, 0.04, "triangle", 0.025); });
    // roll down the chute: quick bright metal ticks (no broadband noise / whoosh)
    [260, 330, 395, 455, 510].forEach((ms, i) => later(ms, () => tone(3100 - i * 180, 0.025, "triangle", 0.02)));
    later(600, () => tone(180, 0.07, "square", 0.05, -40));
    later(760, () => { [988, 1319, 1976].forEach((f, i) => later(i * 70, () => tone(f, 0.09, "square", 0.05))); });
  },
  /** game start: rising fanfare */
  gameStart: () => {
    [523, 659, 784, 1046, 1318].forEach((f, i) => later(i * 85, () => tone(f, 0.1, "square", 0.05)));
    later(470, () => tone(1568, 0.28, "square", 0.05, 200));
  },
  /** change machine: tokens clatter into the tray */
  dispense: (n = 4) => {
    for (let i = 0; i < Math.min(n, 12); i += 1) later(i * 110, () => { noise(0.07, 0.07, 4600 + (i % 3) * 500, 10); tone(2100 + (i % 4) * 150, 0.05, "triangle", 0.03); });
    later(Math.min(n, 12) * 110 + 120, () => hype.jackpot());
  },
  jackpot: () => { [784, 988, 1175, 1568].forEach((f, i) => later(i * 60, () => tone(f, 0.08, "square", 0.045))); },
  /** cabinet attract blip when you walk up */
  attract: (seed = 0) => {
    const base = [392, 440, 494, 523, 587][seed % 5];
    [1, 1.25, 1.5, 2].forEach((m, i) => later(i * 55, () => tone(base * m, 0.05, "square", 0.028)));
  },
  remind: () => { tone(880, 0.05, "square", 0.03); later(90, () => tone(1175, 0.07, "square", 0.03)); },
};

/* -------------------------------------------------------------------------- */
/* Floor arcade MUSIC bed — quiet chiptune arpeggio ONLY.                     */
/* NO filtered-noise hum / rumble / wind (removed after Nov 9 playtest).      */
/* Per-game soundtracks play ONLY in a game run (startGameMusic). Cabinets on */
/* the floor emit only rare single machine blips — never a second song.      */
/* Door-bleed muffler when you're outside on the street / intro doorway.      */
/* -------------------------------------------------------------------------- */
type Bed = { gain: GainNode; timer: number; id?: string };
let floorBed: Bed | null = null;

/** Presence relative to the arcade shell. */
export type ArcadePresence = "outside" | "inside" | "off";
let presence: ArcadePresence = "off";

/** Master bus: floor theme + cabinet leaks → optional lowpass muffler → dest */
let busIn: GainNode | null = null;
let muffler: BiquadFilterNode | null = null;
let busOut: GainNode | null = null;
/** Safety limiter so the louder door-bleed / floor mix never clips. */
let limiter: DynamicsCompressorNode | null = null;

/* Arcade theme is a PannerNode at the floor center; distance falloff makes the street quieter.
 * A lowpass muffler still dulls the mix while you're outside. */
const BUS_INSIDE = 3.6;
const ARCADE_SRC = { x: 0, y: 1.6, z: -10 };
const DOOR_X = 0;
const DOOR_Z = 0.2; // glass doors in scene.ts
const DOOR_NEAR_D = 1.6;
const DOOR_FAR_D = 16;
/** 0 = far on the street, 1 = standing in the doorway. Updated per frame (muffler only). */
let doorNear = 0.3;
const DOOR_CUT_FAR = 1600; // Hz — muffled through the wall, still in the phone-speaker band
const DOOR_CUT_NEAR = 4200; // Hz — at the doors, brighter
const FLOOR_OUTSIDE = 1; // panner handles distance; don't boost the street
const LEAK_OUTSIDE = 0; // cabinet blips stay inside
const LEAK_OUTSIDE_CUT = 1600;
const LEAK_INSIDE_MAX = 0.6;
let arcadePanner: PannerNode | null = null;

type Leak = {
  id: string;
  x: number;
  z: number;
  gain: GainNode;
  filter: BiquadFilterNode;
  pan: StereoPannerNode;
  timer: number;
  step: number;
  sfxAt: number;
};
let leaks: Leak[] = [];

/** Cabinet world positions — keep in sync with scene.ts buildCabinets layout. */
const CAB_POS: { id: string; x: number; z: number }[] = [
  { id: "stack", x: -8.35, z: -7.2 },
  { id: "pilot", x: -8.35, z: -11.2 },
  { id: "orbit", x: 8.35, z: -7.2 },
  { id: "beam", x: 8.35, z: -11.2 },
  { id: "flip", x: 0, z: -15.2 },
];

function placePanner(p: PannerNode, x: number, y: number, z: number, t?: number) {
  if (p.positionX) {
    if (t != null) {
      p.positionX.setValueAtTime(x, t);
      p.positionY.setValueAtTime(y, t);
      p.positionZ.setValueAtTime(z, t);
    } else {
      p.positionX.value = x;
      p.positionY.value = y;
      p.positionZ.value = z;
    }
  } else {
    (p as PannerNode & { setPosition?: (x: number, y: number, z: number) => void }).setPosition?.(x, y, z);
  }
}
function makePanner(a: AudioContext, x: number, y: number, z: number, refD: number, maxD: number, rolloff: number) {
  const p = a.createPanner();
  p.panningModel = "equalpower";
  p.distanceModel = "inverse";
  p.refDistance = refD;
  p.maxDistance = maxD;
  p.rolloffFactor = rolloff;
  p.coneInnerAngle = 360;
  p.coneOuterAngle = 360;
  placePanner(p, x, y, z);
  return p;
}
function setListener(a: AudioContext, px: number, py: number, pz: number, yaw: number, t: number) {
  const l = a.listener;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  if (l.positionX) {
    l.positionX.setValueAtTime(px, t);
    l.positionY.setValueAtTime(py, t);
    l.positionZ.setValueAtTime(pz, t);
    l.forwardX.setValueAtTime(fx, t);
    l.forwardY.setValueAtTime(0, t);
    l.forwardZ.setValueAtTime(fz, t);
    l.upX.setValueAtTime(0, t);
    l.upY.setValueAtTime(1, t);
    l.upZ.setValueAtTime(0, t);
  } else {
    const L = l as AudioListener & { setPosition?: (x: number, y: number, z: number) => void; setOrientation?: (fx: number, fy: number, fz: number, ux: number, uy: number, uz: number) => void };
    L.setPosition?.(px, py, pz);
    L.setOrientation?.(fx, 0, fz, 0, 1, 0);
  }
}

function ensureBus(a: AudioContext) {
  if (busIn && muffler && busOut && arcadePanner) return;
  if (!busIn) {
    busIn = a.createGain();
    busIn.gain.value = 1;
  }
  if (!muffler) {
    muffler = a.createBiquadFilter();
    muffler.type = "lowpass";
    muffler.frequency.value = 18000;
    muffler.Q.value = 0.7;
  }
  if (!busOut) {
    busOut = a.createGain();
    busOut.gain.value = 0;
  }
  if (!arcadePanner) {
    arcadePanner = makePanner(a, ARCADE_SRC.x, ARCADE_SRC.y, ARCADE_SRC.z, 6, 40, 1.6);
  }
  if (!limiter) {
    limiter = a.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.knee.value = 8;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.2;
  }
  try { busIn.disconnect(); } catch { /* */ }
  try { muffler.disconnect(); } catch { /* */ }
  try { busOut.disconnect(); } catch { /* */ }
  try { arcadePanner.disconnect(); } catch { /* */ }
  busIn.connect(muffler);
  muffler.connect(busOut);
  busOut.connect(arcadePanner);
  arcadePanner.connect(limiter);
  limiter.connect(a.destination);
}

function setParam(param: AudioParam, value: number, t: number, snap: boolean, tau: number) {
  param.cancelScheduledValues(t);
  if (snap) {
    param.setValueAtTime(value, t);
    return;
  }
  param.setTargetAtTime(value, t, tau);
}

function applyPresenceGains(t: number, snap = false) {
  if (!busOut || !muffler || !busIn) return;
  const mute = arcadeMuted || presence === "off" || pageHidden;
  const targetBus = mute ? 0 : BUS_INSIDE;
  const targetCut = presence === "outside" ? DOOR_CUT_FAR + doorNear * doorNear * (DOOR_CUT_NEAR - DOOR_CUT_FAR) : presence === "inside" ? 16000 : 18000;
  const tau = snap ? 0.02 : 0.35;
  setParam(busOut.gain, targetBus, t, snap, tau);
  setParam(muffler.frequency, targetCut, t, snap, tau);
  setParam(muffler.Q, 0.7, t, snap, tau);
  if (floorBed) {
    const fg = mute ? 0 : presence === "outside" ? FLOOR_OUTSIDE : 1;
    setParam(floorBed.gain.gain, fg, t, snap, tau);
  }
  muteWorldFx(arcadeMuted || presence === "off");
}

/** outside = muffled door-bleed; inside = full floor + spatial leaks; off = silent (in-cabinet). */
export function setArcadePresence(p: ArcadePresence) {
  const changed = p !== presence;
  presence = p;
  audioDebug.presence = p;
  const a = ac();
  if (!a) return;
  ensureBus(a);
  if (changed) applyPresenceGains(a.currentTime, false);
  if (p === "off") return;
  // ensure beds are running whenever we're present in the shell
  if (!floorBed) startAmbient();
  if (!leaks.length) startCabinetLeaks();
}

export function getArcadePresence() {
  return presence;
}

/* Floor theme = ONE pre-rendered loop played by a looping AudioBufferSourceNode on the audio thread.
 * Main-thread work (UI taps, panel opens, the 3D player card, share sheets, GC on phones) can't stall,
 * rewind or restart it. startAmbient() is a no-op while it's playing.
 *
 * Nov 10 fix: the old theme was a 32-step / 6.08 s loop, so it audibly went back to bar 1 every six
 * seconds — while you tap through the player card that reads as "the music restarts on every tap".
 * The theme is now a through-composed 192-step (~36.5 s) song in six sections (A A' B B' C A''): the
 * arp pattern, chords, lead line and bass change section to section, so nothing repeats inside half a
 * minute. Tonal only: square/triangle voices, no noise, no rumble / wind / hum. */
const FLOOR_PACE = 0.19;
const FLOOR_SECTION = 32;
type FloorSection = { prog: number[][]; arp: number[]; lead?: number[]; leadOct?: number; bassEvery: number; sparse?: boolean };
// A minor. Chords as [root, third, fifth] in Hz (A3 = 220).
const AM = [220, 262, 330], FM = [175, 220, 262], CM = [262, 330, 392], GM = [196, 247, 294], EM = [165, 208, 247], DM = [147, 175, 220];
// lead motifs: index into the current chord (0..2) or -1 = rest; one entry per step (8 per bar)
const MOTIF_A = [2, -1, 1, -1, 0, -1, 1, 2];
const MOTIF_B = [0, 1, 2, -1, 2, 1, 0, -1];
const MOTIF_C = [2, -1, -1, 1, -1, -1, 0, -1];
const FLOOR_FORM: FloorSection[] = [
  { prog: [AM, FM, CM, GM], arp: [0, 1, 2], bassEvery: 8 },                              // A
  { prog: [AM, FM, CM, GM], arp: [0, 1, 2], lead: MOTIF_A, leadOct: 4, bassEvery: 4 },   // A' + lead
  { prog: [FM, GM, EM, AM], arp: [0, 1, 2, 1], lead: MOTIF_B, leadOct: 2, bassEvery: 4 },// B
  { prog: [DM, AM, FM, EM], arp: [2, 1, 0, 1], lead: MOTIF_B, leadOct: 4, bassEvery: 4 },// B'
  { prog: [AM, GM, FM, EM], arp: [0, 2], lead: MOTIF_C, leadOct: 2, bassEvery: 8, sparse: true }, // C breakdown
  { prog: [AM, FM, CM, GM], arp: [0, 1, 2, 2], lead: MOTIF_A, leadOct: 2, bassEvery: 2 }, // A'' (turnaround)
];
const FLOOR_STEPS = FLOOR_SECTION * FLOOR_FORM.length; // 192 steps
const FLOOR_LOOP = FLOOR_PACE * FLOOR_STEPS; // ~36.5 s
let floorBuf: AudioBuffer | null = null;
let floorRender: Promise<AudioBuffer | null> | null = null;
/** Song position (s) carried across stop/start so the theme never jumps back to bar 1. */
let floorOffset = 0;
type FloorPlay = { src: AudioBufferSourceNode; at: number; from: number; alive: boolean };
let floorPlay: FloorPlay | null = null;
function floorPos() {
  if (!floorPlay || !ctx) return floorOffset;
  return floorPlay.from + Math.max(0, ctx.currentTime - floorPlay.at);
}
if (typeof window !== "undefined") {
  Object.defineProperty(audioDebug, "floorTime", { get: () => floorPos(), enumerable: true });
  Object.defineProperty(audioDebug, "floorSteps", { get: () => Math.floor(floorPos() / FLOOR_PACE), enumerable: true });
  Object.defineProperty(audioDebug, "floorLoop", { get: () => FLOOR_LOOP, enumerable: true });
}
function renderFloor(): Promise<AudioBuffer | null> {
  if (floorBuf) return Promise.resolve(floorBuf);
  if (floorRender) return floorRender;
  try {
    // 32 kHz mono is plenty for square/triangle chiptune and keeps the 36 s buffer ~4.7 MB on phones
    const sr = 32000;
    const len = Math.ceil(FLOOR_LOOP * sr);
    const OAC = window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    const o = new OAC!(1, len, sr);
    const note = (type: OscillatorType, f: number, t: number, peak: number, decay: number) => {
      const osc = o.createOscillator();
      const g = o.createGain();
      osc.type = type;
      osc.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
      osc.connect(g);
      g.connect(o.destination);
      osc.start(t);
      osc.stop(Math.min(FLOOR_LOOP, t + decay + 0.02));
    };
    for (let step = 0; step < FLOOR_STEPS; step += 1) {
      const t = step * FLOOR_PACE;
      const sec = FLOOR_FORM[Math.floor(step / FLOOR_SECTION)];
      const s = step % FLOOR_SECTION;
      const ch = sec.prog[Math.floor(s / 8) % sec.prog.length];
      // arpeggio (the old theme's voice), pattern per section
      if (!sec.sparse || s % 2 === 0) {
        const k = sec.arp[s % sec.arp.length];
        note(s % 2 ? "triangle" : "square", ch[k] * (s % 8 >= 4 ? 2 : 1), t, 0.016, 0.16);
      }
      // lead line one or two octaves up (bright enough for phone speakers)
      if (sec.lead && sec.leadOct) {
        const k = sec.lead[s % 8];
        if (k >= 0) note("square", ch[k] * sec.leadOct, t, 0.009, 0.15);
      }
      // bass (tonal triangle, never noise)
      if (s % sec.bassEvery === 0) note("triangle", ch[0] / 2, t, 0.016, sec.bassEvery >= 8 ? 0.9 : 0.45);
      // section pickup sparkle on the last bar of each section
      if (s === FLOOR_SECTION - 2) [2, 2.5, 3].forEach((m, i) => note("triangle", ch[2] * m, t + i * 0.06, 0.006, 0.2));
    }
    floorRender = o.startRendering().then((b) => (floorBuf = b)).catch(() => null);
  } catch {
    floorRender = Promise.resolve(null);
  }
  return floorRender;
}


/* ---- exterior / world FX: lamp posts, backyard UFOs and cows (procedural, positional) ---- */
const LAMP_POS = [
  { x: -10, y: 4.8, z: 6 },
  { x: 10, y: 4.8, z: 6 },
];
/** Lamp buzz: only up close. Gain follows horizontal distance to the post: full at the post, exactly 0 from LAMP_SILENT_D. */
const LAMP_EAR_Y = 1.6;
const LAMP_FULL_D = 1.0;
const LAMP_SILENT_D = 5.5;
const LAMP_GAIN = 0.014;
function lampNear(px: number, pz: number, L: { x: number; z: number }) {
  const d = Math.hypot(px - L.x, pz - L.z);
  const k = Math.max(0, Math.min(1, (d - LAMP_FULL_D) / (LAMP_SILENT_D - LAMP_FULL_D)));
  const g = 1 - k;
  return g * g;
}
const WINDOWS = [
  { x: -7.4, z: -22 },
  { x: 3.85, z: -22 },
];
function windowNear(px: number, pz: number) {
  let best = 0;
  for (const w of WINDOWS) {
    const d = Math.hypot(px - w.x, pz - w.z);
    const g = Math.max(0, 1 - d / 5.5);
    if (g > best) best = g;
  }
  return best * best;
}
type WorldVoice = { gain: GainNode; panner: PannerNode; stop: () => void; alive: boolean };
type UfoVoice = WorldVoice & { beamGain: GainNode };
type CowVoice = WorldVoice & { nextMoo: number };
let lamps: WorldVoice[] = [];
let ufoVoices: UfoVoice[] = [];
let cowVoices: CowVoice[] = [];

function loopNoise(a: AudioContext, seconds = 1.2) {
  const len = Math.max(1, Math.floor(a.sampleRate * seconds));
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i += 1) d[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  return src;
}
function muteWorldFx(mute: boolean) {
  const a = ac();
  const t = a?.currentTime || 0;
  if (mute) for (const L of lamps) L.gain.gain.setTargetAtTime(0, t, 0.08); // unmuted level is set by the distance gate
  if (mute) {
    for (const u of ufoVoices) {
      u.gain.gain.setTargetAtTime(0, t, 0.05);
      u.beamGain.gain.setTargetAtTime(0, t, 0.05);
    }
    for (const c of cowVoices) c.gain.gain.setTargetAtTime(0, t, 0.05);
  }
}
function ensureWorldFx(a: AudioContext) {
  if (lamps.length) return;
  const off = arcadeMuted || presence === "off";
  for (const pos of LAMP_POS) {
    const panner = makePanner(a, pos.x, LAMP_EAR_Y, pos.z, 1.2, 5, 1);
    const gain = a.createGain();
    gain.gain.value = 0;
    void off;
    const osc = a.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = 110;
    const og = a.createGain();
    og.gain.value = 0.32;
    osc.connect(og);
    const noise = loopNoise(a, 1.2);
    const bp = a.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1800;
    bp.Q.value = 5;
    const ng = a.createGain();
    ng.gain.value = 0.22;
    noise.connect(bp);
    bp.connect(ng);
    og.connect(gain);
    ng.connect(gain);
    gain.connect(panner);
    panner.connect(a.destination);
    osc.start();
    noise.start();
    const lamp: WorldVoice = {
      gain,
      panner,
      alive: true,
      stop: () => {
        lamp.alive = false;
        try { osc.stop(); noise.stop(); } catch { /* */ }
        try { osc.disconnect(); noise.disconnect(); og.disconnect(); bp.disconnect(); ng.disconnect(); gain.disconnect(); panner.disconnect(); } catch { /* */ }
      },
    };
    const lampDied = () => { lamp.alive = false; if (!replacingLoops && lamps.includes(lamp)) needsLoopRebuild = true; };
    osc.onended = lampDied;
    noise.onended = lampDied;
    lamps.push(lamp);
  }
  for (let i = 0; i < 3; i += 1) {
    const panner = makePanner(a, -10 + i * 10, 9 + i, -34 - i * 3, 4, 22, 1.3);
    const gain = a.createGain();
    gain.gain.value = 0;
    const hum = a.createOscillator();
    hum.type = "sine";
    hum.frequency.value = 78 + i * 8;
    const lfo = a.createOscillator();
    lfo.type = "sine";
    lfo.frequency.value = 0.18 + i * 0.07;
    const lfoGain = a.createGain();
    lfoGain.gain.value = 6;
    lfo.connect(lfoGain);
    lfoGain.connect(hum.frequency);
    const hg = a.createGain();
    hg.gain.value = 0.45;
    hum.connect(hg);
    hg.connect(gain);
    const beamOsc = a.createOscillator();
    beamOsc.type = "triangle";
    beamOsc.frequency.value = 420;
    const beamGain = a.createGain();
    beamGain.gain.value = 0;
    beamOsc.connect(beamGain);
    beamGain.connect(gain);
    gain.connect(panner);
    panner.connect(a.destination);
    hum.start();
    lfo.start();
    beamOsc.start();
    const ufo: UfoVoice = {
      gain,
      beamGain,
      panner,
      alive: true,
      stop: () => {
        ufo.alive = false;
        try { hum.stop(); lfo.stop(); beamOsc.stop(); } catch { /* */ }
        try { hum.disconnect(); lfo.disconnect(); lfoGain.disconnect(); hg.disconnect(); beamOsc.disconnect(); beamGain.disconnect(); gain.disconnect(); panner.disconnect(); } catch { /* */ }
      },
    };
    const ufoDied = () => { ufo.alive = false; if (!replacingLoops && ufoVoices.includes(ufo)) needsLoopRebuild = true; };
    hum.onended = ufoDied;
    lfo.onended = ufoDied;
    beamOsc.onended = ufoDied;
    ufoVoices.push(ufo);
  }
  for (let i = 0; i < 7; i += 1) {
    const panner = makePanner(a, 0, 0.8, -32, 3, 16, 1.6);
    const gain = a.createGain();
    gain.gain.value = 0;
    gain.connect(panner);
    panner.connect(a.destination);
    cowVoices.push({
      gain,
      panner,
      alive: true,
      nextMoo: a.currentTime + 2 + i * 1.4,
      stop: () => {
        try { gain.disconnect(); panner.disconnect(); } catch { /* */ }
      },
    });
  }
}
function stopWorldFx() {
  replacingLoops = true;
  for (const x of [...lamps, ...ufoVoices, ...cowVoices]) x.stop();
  lamps = [];
  ufoVoices = [];
  cowVoices = [];
  replacingLoops = false;
}
function moo(a: AudioContext, dest: AudioNode, t: number) {
  const o1 = a.createOscillator();
  const o2 = a.createOscillator();
  const g = a.createGain();
  const lp = a.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 700;
  o1.type = "sawtooth";
  o2.type = "triangle";
  o1.frequency.setValueAtTime(220, t);
  o1.frequency.exponentialRampToValueAtTime(140, t + 0.45);
  o2.frequency.setValueAtTime(330, t);
  o2.frequency.exponentialRampToValueAtTime(180, t + 0.45);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.045, t + 0.05);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  o1.connect(lp);
  o2.connect(lp);
  lp.connect(g);
  g.connect(dest);
  o1.start(t);
  o2.start(t);
  o1.stop(t + 0.55);
  o2.stop(t + 0.55);
}

function ensureFloorLoop(a: AudioContext, force = false) {
  if (!floorBed) return;
  if (floorPlay?.alive && !force) return;
  if (!floorBuf) {
    void renderFloor().then((buf) => { if (buf && ctx) ensureFloorLoop(ctx); });
    return;
  }
  if (floorPlay) {
    floorOffset = floorPos();
    replacingLoops = true;
    try { floorPlay.src.stop(); floorPlay.src.disconnect(); } catch { /* */ }
    replacingLoops = false;
    floorPlay.alive = false;
    floorPlay = null;
  }
  const src = a.createBufferSource();
  src.buffer = floorBuf;
  src.loop = true;
  src.connect(floorBed.gain);
  const from = ((floorOffset % FLOOR_LOOP) + FLOOR_LOOP) % FLOOR_LOOP;
  const at = a.currentTime + 0.02;
  src.start(at, from);
  const play: FloorPlay = { src, at, from: floorOffset, alive: true };
  src.onended = () => {
    if (floorPlay !== play) return;
    play.alive = false;
    floorOffset = floorPos();
    if (!replacingLoops) needsLoopRebuild = true;
  };
  floorPlay = play;
  audioDebug.floorPlayStarts += 1;
}

export function startAmbient() {
  void renderFloor(); // pre-render on load (OfflineAudioContext needs no gesture) → instant start on first tap
  const a = ac();
  if (!a) return;
  ensureBus(a);
  if (floorBed) {
    ensureWorldFx(a);
    return; // singleton: already playing → no-op (never rebuild / rewind on UI taps)
  }
  const gain = a.createGain();
  gain.gain.value = 0;
  gain.connect(busIn!);
  const bed: Bed = { gain, timer: 0, id: "floor" };
  floorBed = bed;
  audioDebug.floorStarts += 1;
  void renderFloor().then((buf) => {
    if (!buf || floorBed !== bed) return;
    ensureFloorLoop(a);
  });
  if (!leaks.length) startCabinetLeaks();
  ensureWorldFx(a);
  applyPresenceGains(a.currentTime, false);
}

export function stopAmbient() {
  if (floorBed) {
    audioDebug.floorStops += 1;
    try {
      floorBed.gain.gain.cancelScheduledValues(ac()?.currentTime || 0);
      floorBed.gain.disconnect();
    } catch {
      /* */
    }
    floorBed = null;
  }
  if (floorPlay) {
    floorOffset = floorPos();
    floorPlay.alive = false;
    try {
      floorPlay.src.stop();
      floorPlay.src.disconnect();
    } catch {
      /* */
    }
    floorPlay = null;
  }
  stopCabinetLeaks();
  stopWorldFx();
}

function startCabinetLeaks() {
  if (leaks.length) return;
  const a = ac();
  if (!a) return;
  ensureBus(a);
  const now = a.currentTime;
  for (let i = 0; i < CAB_POS.length; i += 1) {
    const cab = CAB_POS[i];
    const filter = a.createBiquadFilter();
    filter.type = "lowpass";
    // start muffled (far); spatial opens this when you walk up
    filter.frequency.value = LEAK_OUTSIDE_CUT;
    filter.Q.value = 0.85;
    const pan = a.createStereoPanner();
    pan.pan.value = Math.max(-0.85, Math.min(0.85, cab.x / 10));
    const gain = a.createGain();
    // outside door-bleed baseline; spatial overrides when inside
    gain.gain.value = LEAK_OUTSIDE;
    gain.connect(filter);
    filter.connect(pan);
    pan.connect(busIn!);
    // NO in-game soundtrack here: per-game music plays ONLY inside a game run
    // (startGameMusic). Floor cabinets only emit a rare, single non-melodic
    // "machine" blip (coin/sparkle) in the floor theme's key (A minor pentatonic)
    // so nothing layers a second song over the floor theme.
    const BLIPS = [880, 1047, 1319, 1568, 1760];
    let step = i * 3;
    const pace = 400;
    const timer = window.setInterval(() => {
      if (arcadeMuted || presence === "off") return;
      if (a.state !== "running") return;
      const leak = leaks.find((l) => l.id === cab.id);
      if (!leak) return;
      const t = a.currentTime;
      if (t >= leak.sfxAt) {
        leak.sfxAt = t + 5.5 + ((i * 3 + step) % 7) * 0.6;
        const s = a.createOscillator();
        const sg = a.createGain();
        s.type = "triangle";
        s.frequency.value = BLIPS[(i + step) % BLIPS.length];
        sg.gain.setValueAtTime(0.014, t);
        sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
        s.connect(sg);
        sg.connect(leak.gain);
        s.start(t);
        s.stop(t + 0.12);
      }
      step += 1;
      leak.step = step;
    }, pace);
    leaks.push({
      id: cab.id,
      x: cab.x,
      z: cab.z,
      gain,
      filter,
      pan,
      timer,
      step,
      sfxAt: now + 2.5 + i * 1.3,
    });
  }
}

function stopCabinetLeaks() {
  for (const L of leaks) {
    window.clearInterval(L.timer);
    try {
      L.gain.disconnect();
      L.filter.disconnect();
      L.pan.disconnect();
    } catch {
      /* */
    }
  }
  leaks = [];
}

/**
 * Update listener, arcade muffler, cabinet leaks, and exterior FX from the player pose.
 * Arcade theme is positional at the floor center; lamps / UFOs / cows have their own panners.
 */
export function updateArcadeSpatial(
  px: number,
  pz: number,
  py = 1.6,
  yaw = 0,
  world?: {
    ufos: { x: number; y: number; z: number; state: string }[];
    cows: { x: number; y: number; z: number; visible: boolean; state: string }[];
  },
) {
  lastPose = { px, pz, py, yaw, world: world ? { ufos: world.ufos, cows: world.cows } : lastPose.world };
  const a = ac();
  if (!a) return;
  const t = a.currentTime;
  setListener(a, px, py, pz, yaw, t);
  if (presence !== "off") {
    const want: ArcadePresence = pz > 0.3 || Math.abs(px) > 24.4 ? "outside" : "inside"; // shops beside the arcade are outdoors-side
    if (want !== presence) {
      presence = want;
      audioDebug.presence = want;
      applyPresenceGains(t, false);
    }
    if (presence === "outside" && muffler) {
      const d = Math.hypot(px - DOOR_X, pz - DOOR_Z);
      const k = Math.max(0, Math.min(1, (d - DOOR_NEAR_D) / (DOOR_FAR_D - DOOR_NEAR_D)));
      const next = 1 - k * k * (3 - 2 * k);
      if (Math.abs(next - doorNear) > 0.004) {
        doorNear = next;
        muffler.frequency.setTargetAtTime(DOOR_CUT_FAR + doorNear * doorNear * (DOOR_CUT_NEAR - DOOR_CUT_FAR), t, 0.15);
      }
    }
  }
  for (const L of leaks) {
    if (presence === "outside" || presence === "off") {
      L.gain.gain.setTargetAtTime(arcadeMuted || presence === "off" ? 0 : LEAK_OUTSIDE, t, 0.2);
      L.filter.frequency.setTargetAtTime(LEAK_OUTSIDE_CUT, t, 0.25);
      L.pan.pan.setTargetAtTime(Math.max(-0.7, Math.min(0.7, L.x / 12)), t, 0.25);
      continue;
    }
    const dx = L.x - px;
    const dz = L.z - pz;
    const dist = Math.hypot(dx, dz);
    const near = Math.max(0, 1 - dist / 11);
    const vol = arcadeMuted ? 0 : near * near * LEAK_INSIDE_MAX;
    const cut = 700 + near * near * 9000;
    const pan = Math.max(-0.9, Math.min(0.9, dx / Math.max(2.5, dist)));
    L.gain.gain.setTargetAtTime(vol, t, 0.08);
    L.filter.frequency.setTargetAtTime(cut, t, 0.1);
    L.pan.pan.setTargetAtTime(pan, t, 0.1);
  }
  const extOn = presence !== "off" && !arcadeMuted && !pageHidden;
  lamps.forEach((L, i) => {
    const pos = LAMP_POS[i];
    const vol = extOn && pos ? LAMP_GAIN * lampNear(px, pz, pos) : 0;
    setParam(L.gain.gain, vol, t, vol === 0, 0.08);
  });
  audioDebug.lamp = lamps.map((L) => L.gain.gain.value);
  const wGain = extOn ? windowNear(px, pz) : 0;
  if (world) {
    world.ufos.forEach((u, i) => {
      const v = ufoVoices[i];
      if (!v) return;
      placePanner(v.panner, u.x, u.y, u.z, t);
      const vol = wGain * 0.035;
      setParam(v.gain.gain, vol, t, vol === 0, 0.12);
      const beaming = u.state === "beam" || u.state === "probe";
      setParam(v.beamGain.gain, vol && beaming ? 0.22 : 0, t, !(vol && beaming), 0.08);
    });
    world.cows.forEach((c, i) => {
      const v = cowVoices[i];
      if (!v) return;
      placePanner(v.panner, c.x, Math.max(0.4, c.y), c.z, t);
      const vol = wGain && c.visible ? 0.03 : 0;
      setParam(v.gain.gain, vol, t, vol === 0, 0.12);
      if (vol > 0.008 && t >= v.nextMoo && (c.state === "graze" || c.state === "lift")) {
        moo(a, v.gain, t);
        v.nextMoo = t + 5 + ((i * 1.7 + t) % 8);
      }
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Per-cabinet in-game MUSIC — unique hype loops. No rumble/wind/hum noise.   */
/* Starts on run, fades out when leaving the cabinet back to the floor.       */
/* -------------------------------------------------------------------------- */
let gameBed: Bed | null = null;
/** Bumps whenever game music starts or floor-return is scheduled — cancels stale restores. */
let musicEpoch = 0;

type Tune = {
  /** chord roots / arp notes in Hz */
  prog: number[][];
  /** ms between arp steps */
  pace: number;
  /** lead wave */
  lead: OscillatorType;
  /** bass wave */
  bass: OscillatorType;
  /** lead volume */
  leadVol: number;
  /** bass volume */
  bassVol: number;
  /** optional pulse every N steps (hype kick-ish tone, still tonal — not noise) */
  pulseEvery?: number;
  pulseFreq?: number;
};

/** Distinct stay/spend/win vibes per playable cabinet (+ hidden ids for safety). */
const GAME_TUNES: Record<string, Tune> = {
  // Unknown Stack — climbing tension, stepwise rise (stack higher → spend to continue)
  stack: {
    prog: [
      [196, 247, 294],
      [220, 262, 330],
      [247, 294, 370],
      [262, 330, 392],
    ],
    pace: 160,
    lead: "square",
    bass: "triangle",
    leadVol: 0.016,
    bassVol: 0.028,
    pulseEvery: 16,
    pulseFreq: 98,
  },
  // Wormhole Pilot — swirling ascending fifths, urgency through the gates
  pilot: {
    prog: [
      [165, 247, 330],
      [185, 277, 370],
      [208, 311, 415],
      [233, 349, 466],
    ],
    pace: 140,
    lead: "sawtooth",
    bass: "triangle",
    leadVol: 0.012,
    bassVol: 0.024,
    pulseEvery: 8,
    pulseFreq: 82,
  },
  // Orbit Hop — buoyant bouncing thirds, keep hopping
  orbit: {
    prog: [
      [262, 330, 392],
      [294, 370, 440],
      [330, 415, 494],
      [294, 370, 440],
    ],
    pace: 150,
    lead: "triangle",
    bass: "square",
    leadVol: 0.018,
    bassVol: 0.02,
    pulseEvery: 4,
    pulseFreq: 131,
  },
  // Beam Drop — pulsing drop tension, grab the prize
  beam: {
    prog: [
      [147, 220, 294],
      [156, 233, 311],
      [175, 262, 349],
      [196, 294, 392],
    ],
    pace: 170,
    lead: "square",
    bass: "sawtooth",
    leadVol: 0.014,
    bassVol: 0.022,
    pulseEvery: 8,
    pulseFreq: 73,
  },
  // Gravity Flip — flip-flopping major/minor tease, dodge and chase the win
  flip: {
    prog: [
      [220, 277, 330],
      [233, 294, 349],
      [247, 311, 370],
      [262, 330, 392],
    ],
    pace: 145,
    lead: "square",
    bass: "triangle",
    leadVol: 0.015,
    bassVol: 0.026,
    pulseEvery: 8,
    pulseFreq: 110,
  },
  // hidden / fallbacks (not on floor cabinets, still unique if ever played)
  runner: {
    prog: [
      [130, 196, 262],
      [146, 220, 293],
      [164, 246, 328],
      [174, 261, 349],
    ],
    pace: 130,
    lead: "sawtooth",
    bass: "square",
    leadVol: 0.013,
    bassVol: 0.022,
    pulseEvery: 4,
    pulseFreq: 65,
  },
  catcher: {
    prog: [
      [349, 440, 523],
      [392, 494, 587],
      [440, 554, 659],
      [392, 494, 587],
    ],
    pace: 155,
    lead: "triangle",
    bass: "triangle",
    leadVol: 0.017,
    bassVol: 0.02,
    pulseEvery: 16,
    pulseFreq: 175,
  },
};

let pendingStop: number | null = null;
/** The cabinet whose track should be playing (set even when the context can't run yet), so a later tap or a
 *  tab-return recover starts the right loop instead of leaving the cabinet silent (Nov 12). */
let wantedGame: string | null = null;

export function startGameMusic(gameId: string) {
  // Idempotent: ONE track per run. Taps / clicks / re-renders / remounts never rewind it.
  if (pendingStop !== null && gameBed && gameBed.id === gameId) {
    // quick unmount→remount of the same cabinet (e.g. React re-mount): keep the running track
    window.clearTimeout(pendingStop);
    pendingStop = null;
  }
  if (gameBed && gameBed.id === gameId) {
    presence = "off";
    setGameFx(true);
    const a = ac();
    if (a) {
      ensureBus(a);
      applyPresenceGains(a.currentTime, true);
      if (!arcadeMuted) gameBed.gain.gain.setTargetAtTime(1, a.currentTime, 0.05);
    }
    return;
  }
  musicEpoch += 1;
  if (pendingStop !== null) { window.clearTimeout(pendingStop); pendingStop = null; }
  stopGameMusic(true);
  wantedGame = gameId;
  // yield the whole floor soundscape (theme + cabinet leaks) to the cabinet you're playing
  setArcadePresence("off");
  stopAmbient();
  setGameFx(true);
  const a = ac();
  if (!a) return;
  const tune = GAME_TUNES[gameId] || GAME_TUNES.stack;
  const gain = a.createGain();
  gain.gain.value = 0;
  gain.gain.linearRampToValueAtTime(arcadeMuted ? 0 : 1, a.currentTime + 0.6);
  gain.connect(a.destination);
  const dur = tune.pace / 1000;
  const voice = (type: OscillatorType, f: number, vol: number, t: number, len: number, stop: number) => {
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type;
    o.frequency.value = f;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g);
    g.connect(gain);
    o.start(t);
    o.stop(t + stop);
  };
  const note = (step: number, t: number) => {
    // 4-section form (128 steps): the 4-chord / 32-step phrase used to repeat verbatim every ~5 s, which
    // reads as the track restarting. Sections vary contour, chord order and add a counter-line.
    const sec = Math.floor(step / 32) % 4;
    const bar = Math.floor(step / 8) + (sec === 2 ? 2 : 0);
    const ch = tune.prog[bar % tune.prog.length];
    const octave = sec === 1 ? (step % 8 >= 4 ? 1 : 2) : step % 8 >= 4 ? 2 : 1;
    const k = sec === 2 ? 2 - (step % 3) : step % 3;
    // lead arp — builds energy, suggests climb / spend / win
    voice(tune.lead, ch[k] * octave, tune.leadVol, t, Math.min(0.22, tune.pace / 700), 0.24);
    if (sec === 3 && step % 2 === 1) voice("triangle", ch[(step + 1) % 3] * 4, tune.leadVol * 0.5, t, 0.12, 0.14);
    // bass on downbeats
    if (step % 4 === 0) voice(tune.bass, ch[0] / 2, tune.bassVol, t, 0.55, 0.6);
    // tonal pulse (not noise) — heartbeat of the cabinet
    if (tune.pulseEvery && step % tune.pulseEvery === 0 && tune.pulseFreq) voice("triangle", tune.pulseFreq, 0.03, t, 0.12, 0.14);
    // every 32 steps a bright "almost there" sparkle — stay / spend nudge
    if (step % 32 === 24) [ch[2] * 2, ch[2] * 2.5, ch[2] * 3].forEach((ff, i) => voice("triangle", ff, 0.012, t + i * 0.05, 0.18, 0.2));
  };
  // Look-ahead scheduler on the AudioContext clock: notes are queued ~120 ms ahead, so busy frames
  // (taps, re-renders, GC on phones) can't stall or stutter the beat. The step counter only moves forward.
  let step = 0;
  let next = a.currentTime + 0.05;
  const AHEAD = 0.12;
  const timer = window.setInterval(() => {
    if (!gameBed || gameBed.id !== gameId) return;
    const now = a.currentTime;
    if (a.state !== "running") { next = Math.max(next, now + 0.05); return; } // no piled-up burst on resume
    if (next < now - 0.25) {
      // fell far behind (tab hidden / long stall): jump ahead but keep the musical position going
      const missed = Math.floor((now - next) / dur);
      step += missed;
      next += missed * dur;
    }
    while (next < now + AHEAD) {
      if (!arcadeMuted) note(step, Math.max(next, now));
      step += 1;
      next += dur;
    }
    audioDebug.steps = step;
    audioDebug.songTime = step * dur;
    audioDebug.ctxTime = now;
  }, 25);
  gameBed = { gain, timer, id: gameId };
  audioDebug.gameStarts[gameId] = (audioDebug.gameStarts[gameId] || 0) + 1;
  audioDebug.track = gameId;
  audioDebug.steps = 0;
  audioDebug.songTime = 0;
}

export function stopGameMusic(immediate = false) {
  wantedGame = null;
  setGameFx(false);
  if (pendingStop !== null) { window.clearTimeout(pendingStop); pendingStop = null; }
  if (!gameBed) return;
  const bed = gameBed;
  gameBed = null;
  audioDebug.gameStops += 1;
  audioDebug.track = "";
  window.clearInterval(bed.timer);
  const a = ac();
  try {
    if (a && !immediate) {
      bed.gain.gain.cancelScheduledValues(a.currentTime);
      bed.gain.gain.setValueAtTime(bed.gain.gain.value, a.currentTime);
      bed.gain.gain.linearRampToValueAtTime(0, a.currentTime + 0.35);
      window.setTimeout(() => {
        try {
          bed.gain.disconnect();
        } catch {
          /* */
        }
      }, 400);
    } else {
      bed.gain.disconnect();
    }
  } catch {
    /* */
  }
}

/** Call when leaving a cabinet back to the walk-in floor. */
export function returnToFloorMusic() {
  setGameFx(false);
  const epoch = musicEpoch;
  // Defer the stop a beat: an immediate re-mount of the same cabinet (startGameMusic with the same id)
  // cancels it, so the track is never torn down and rebuilt mid-run.
  if (pendingStop !== null) window.clearTimeout(pendingStop);
  pendingStop = window.setTimeout(() => {
    pendingStop = null;
    if (epoch !== musicEpoch) return;
    stopGameMusic(false);
    restoreFloor(epoch);
  }, 120);
}
function restoreFloor(epoch: number) {
  // small delay so the fade doesn't clash with the floor theme kick-in
  window.setTimeout(() => {
    // A new startGameMusic() (same or other cabinet) cancels this restore.
    if (epoch !== musicEpoch) return;
    if (!gameBed) {
      setArcadePresence("inside");
      startAmbient();
    }
  }, 280);
}


/* ---------------- tab hide / iOS interrupt recover ---------------- */
function kickSilentUnlock(a: AudioContext) {
  try {
    const b = a.createBuffer(1, 1, a.sampleRate);
    const src = a.createBufferSource();
    src.buffer = b;
    src.connect(a.destination);
    src.start(0);
  } catch {
    /* */
  }
}

function snapshotPlayingMedia() {
  playingMedia = [];
  if (typeof document === "undefined") return;
  document.querySelectorAll("audio, video").forEach((node) => {
    const el = node as HTMLMediaElement;
    if (!el.paused && !el.ended) playingMedia.push(el);
  });
}

function resumeHtmlMedia() {
  for (const el of playingMedia.slice()) {
    try {
      if (!el.isConnected) { playingMedia = playingMedia.filter((x) => x !== el); continue; }
      if (el.paused) void el.play().then(() => { playingMedia = playingMedia.filter((x) => x !== el); }).catch(() => undefined);
      else playingMedia = playingMedia.filter((x) => x !== el);
    } catch {
      /* */
    }
  }
}

/** Nov 12 fix: iOS can leave resume() pending forever while the context is "interrupted" (app switch, call,
 *  Control Center, share sheet). A recover that awaited it never finished, so every later recover (tab return,
 *  tap) waited on the stuck one and the music stayed off. Every resume is now capped. */
const RESUME_WAIT_MS = 700;
function settle(p: Promise<unknown>, ms = RESUME_WAIT_MS): Promise<void> {
  return new Promise((res) => {
    const id = window.setTimeout(res, ms);
    p.then(() => { window.clearTimeout(id); res(); }, () => { window.clearTimeout(id); res(); });
  });
}
/** A recover ran but the context did not come back (no gesture yet / still interrupted): the next tap,
 *  statechange → running, or the visible-page watchdog must finish it. */
let recoverOwed = false;
let gestureQueued = false;

function worldFxAlive() {
  if (lamps.length !== LAMP_POS.length || ufoVoices.length !== 3 || cowVoices.length !== 7) return false;
  return [...lamps, ...ufoVoices].every((v) => v.alive);
}

async function resumeAllContexts(gesture = false) {
  resumeAllowed = true;
  const list: AudioContext[] = [];
  if (ctx && ctx.state !== "closed") list.push(ctx);
  const extra = typeof window !== "undefined" ? (window as unknown as { __ctx?: AudioContext }).__ctx : undefined;
  if (extra && extra.state !== "closed" && !list.includes(extra)) list.push(extra);
  for (const a of list) {
    const live = () => (a.state as string) === "running";
    if (live()) continue;
    audioDebug.resumes += 1;
    if (gesture) kickSilentUnlock(a);
    try { await settle(a.resume()); } catch { /* */ }
    // iOS "interrupted" sometimes ignores the first resume()
    if (!live() && (a.state as string) !== "closed") {
      if (gesture) kickSilentUnlock(a);
      try { await settle(a.resume()); } catch { /* */ }
    }
  }
  if (ctx) audioDebug.ctxState = ctx.state;
  notifyUnlock();
}

function onPageHidden() {
  if (pageHidden) return;
  pageHidden = true;
  audioDebug.hidden = true;
  resumeAllowed = false;
  needsLoopRebuild = true;
  snapshotPlayingMedia();
  if (typeof document !== "undefined") {
    document.querySelectorAll("audio, video").forEach((node) => {
      const el = node as HTMLMediaElement;
      if (!el.paused) {
        if (!playingMedia.includes(el)) playingMedia.push(el);
        try { el.pause(); } catch { /* */ }
      }
    });
  }
  const a = ctx;
  if (!a || a.state === "closed") return;
  const t = a.currentTime;
  try {
    if (busOut) { busOut.gain.cancelScheduledValues(t); busOut.gain.setTargetAtTime(0, t, 0.02); }
    if (floorBed) { floorBed.gain.gain.cancelScheduledValues(t); floorBed.gain.gain.setTargetAtTime(0, t, 0.02); }
    if (gameBed) { gameBed.gain.gain.cancelScheduledValues(t); gameBed.gain.gain.setTargetAtTime(0, t, 0.02); }
    if (gameFxGain) { gameFxGain.gain.cancelScheduledValues(t); gameFxGain.gain.setTargetAtTime(0, t, 0.02); }
    muteWorldFx(true);
  } catch {
    /* */
  }
  a.suspend().catch(() => undefined);
}

let recoverBusy: Promise<void> | null = null;
let recovering = false;

/** Resume every AudioContext, rebuild any dead loops once, and restore positional gains. */
export async function recoverArcadeAudio(opts: { gesture?: boolean } = {}) {
  if (typeof document !== "undefined" && document.visibilityState === "hidden" && !opts.gesture) return;
  if (recovering) {
    // a tap while a no-gesture recover is in flight runs again right after it (inside the tap the context was
    // already resumed synchronously by the gesture listener)
    if (opts.gesture) gestureQueued = true;
    return recoverBusy ?? Promise.resolve();
  }
  recovering = true;
  const run = (async () => {
    pageHidden = false;
    audioDebug.hidden = false;
    resumeAllowed = true;
    audioDebug.recovers += 1;
    resumeHtmlMedia();
    await resumeAllContexts(!!opts.gesture);
    const a = ac();
    if (!a) return;
    kickSilentUnlock(a);
    if (a.state !== "running" && a.state !== "closed") {
      try { await settle(a.resume()); } catch { /* */ }
    }
    recoverOwed = (a.state as string) !== "running";
    notifyUnlock();
    const stale = needsLoopRebuild || (floorBed && !floorPlay?.alive) || (presence !== "off" && !worldFxAlive());
    if (stale && presence !== "off") {
      if (!floorBed) startAmbient();
      else {
        // Force-replace after hide/interrupt: onended may not fire until the context is running again,
        // so "alive" can be stale. stop() the old node first so we never double the loop.
        ensureFloorLoop(a, needsLoopRebuild);
        if (needsLoopRebuild || !worldFxAlive()) {
          stopWorldFx();
          ensureWorldFx(a);
          audioDebug.worldRebuilds += 1;
        }
        if (!leaks.length) startCabinetLeaks();
      }
    }
    needsLoopRebuild = false;
    const t = a.currentTime;
    applyPresenceGains(t, true);
    if (wantedGame && !gameBed) startGameMusic(wantedGame);
    if (gameBed && !arcadeMuted) gameBed.gain.gain.setTargetAtTime(1, t, 0.05);
    if (gameFxOn) setGameFx(true);
    updateArcadeSpatial(lastPose.px, lastPose.pz, lastPose.py, lastPose.yaw, lastPose.world);
  })();
  recoverBusy = run.finally(() => {
    recovering = false;
    recoverBusy = null;
    if (gestureQueued) {
      gestureQueued = false;
      void recoverArcadeAudio({ gesture: true });
    }
  });
  return recoverBusy;
}

let lifecycleInstalled = false;
function installAudioLifecycle() {
  if (lifecycleInstalled || typeof window === "undefined") return;
  lifecycleInstalled = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") onPageHidden();
    else void recoverArcadeAudio();
  });
  window.addEventListener("pageshow", () => { void recoverArcadeAudio(); });
  window.addEventListener("pagehide", () => onPageHidden());
  window.addEventListener("focus", () => { void recoverArcadeAudio(); });
  // Watchdog (cheap, visible tab only): a missed return event, a context still suspended/interrupted, or a
  // recover that is still owed gets retried. recoverArcadeAudio() is idempotent and never doubles a loop.
  window.setInterval(() => {
    if (!ctx || ctx.state === "closed" || pageIsHidden() || !audioDebug.everRan) return;
    if (pageHidden || recoverOwed || ctx.state !== "running") {
      audioDebug.watchdog += 1;
      void recoverArcadeAudio();
    }
  }, 1500);
}

export function arcadeAudioProbe() {
  const live = (list: WorldVoice[]) => list.filter((v) => v.alive).length;
  return {
    ctxState: ctx?.state ?? "none",
    presence,
    hidden: pageHidden,
    muted: arcadeMuted,
    floorBeds: floorBed ? 1 : 0,
    floorPlays: floorPlay?.alive ? 1 : 0,
    floorPlayStarts: audioDebug.floorPlayStarts,
    lamps: live(lamps),
    ufos: live(ufoVoices),
    cows: cowVoices.length,
    lampGains: lamps.map((L) => +L.gain.gain.value.toFixed(6)),
    ufoGains: ufoVoices.map((u) => +u.gain.gain.value.toFixed(6)),
    cowGains: cowVoices.map((c) => +c.gain.gain.value.toFixed(6)),
    floorGain: floorBed ? +floorBed.gain.gain.value.toFixed(6) : 0,
    busGain: busOut ? +busOut.gain.value.toFixed(6) : 0,
    gameTrack: gameBed?.id ?? "",
    gameGain: gameBed ? +gameBed.gain.gain.value.toFixed(6) : 0,
    gameFxGain: gameFxGain ? +gameFxGain.gain.value.toFixed(6) : 0,
    recoverOwed,
    recovers: audioDebug.recovers,
    worldRebuilds: audioDebug.worldRebuilds,
    resumes: audioDebug.resumes,
    ctxTime: ctx ? +ctx.currentTime.toFixed(3) : 0,
    lastPose: { x: +lastPose.px.toFixed(3), z: +lastPose.pz.toFixed(3) },
  };
}

if (typeof window !== "undefined") {
  const w = window as unknown as { __arcadeAudioProbe?: typeof arcadeAudioProbe; __arcadeAudioRecover?: typeof recoverArcadeAudio };
  w.__arcadeAudioProbe = arcadeAudioProbe;
  w.__arcadeAudioRecover = recoverArcadeAudio;
}


/**
 * Tattoo-machine buzz (ABDUCTION INK, preview): a rotary / coil hum — a detuned saw pair around 95 Hz with a fast
 * ~48 Hz flutter, a filtered noise "bite" and a faint needle tick. Honors the arcade mute toggle (silent when muted)
 * and ramps in / out so it never clicks. Returns a handle; stop() fades it out and frees the nodes.
 */
export function tattooMachine(intensity = 1): { stop: () => void } {
  const a = ac();
  if (!a || arcadeMuted || a.state !== "running") return { stop: () => {} };
  const t = a.currentTime;
  const out = a.createGain(); out.gain.setValueAtTime(0, t); out.gain.linearRampToValueAtTime(0.085 * intensity, t + 0.12);
  const lp = a.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1400; lp.Q.value = 0.7;
  const flutter = a.createGain(); flutter.gain.value = 0.55;
  const amp = a.createGain(); amp.gain.value = 0.55;
  const lfo = a.createOscillator(); lfo.type = "square"; lfo.frequency.value = 47; lfo.connect(flutter); flutter.connect(amp.gain);
  const o1 = a.createOscillator(); o1.type = "sawtooth"; o1.frequency.value = 92;
  const o2 = a.createOscillator(); o2.type = "sawtooth"; o2.frequency.value = 94.5;
  const o3 = a.createOscillator(); o3.type = "square"; o3.frequency.value = 184; const g3 = a.createGain(); g3.gain.value = 0.18;
  const nb = a.createBuffer(1, a.sampleRate * 1, a.sampleRate); const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const ns = a.createBufferSource(); ns.buffer = nb; ns.loop = true;
  const bp = a.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 2600; bp.Q.value = 1.4; const gn = a.createGain(); gn.gain.value = 0.14;
  const wob = a.createOscillator(); wob.frequency.value = 5.3; const wg = a.createGain(); wg.gain.value = 3; wob.connect(wg); wg.connect(o1.frequency); wg.connect(o2.frequency);
  o1.connect(amp); o2.connect(amp); o3.connect(g3); g3.connect(amp); ns.connect(bp); bp.connect(gn); gn.connect(amp);
  amp.connect(lp); lp.connect(out); out.connect(a.destination);
  for (const n of [lfo, o1, o2, o3, ns, wob]) n.start(t);
  let done = false;
  return {
    stop: () => {
      if (done) return; done = true;
      const u = a.currentTime; out.gain.cancelScheduledValues(u); out.gain.setValueAtTime(out.gain.value, u); out.gain.linearRampToValueAtTime(0, u + 0.18);
      window.setTimeout(() => { for (const n of [lfo, o1, o2, o3, ns, wob]) { try { n.stop(); } catch { /* ended */ } } out.disconnect(); }, 260);
    },
  };
}
