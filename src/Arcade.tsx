import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createSim, stepSim, revive, FP, W, H, GAMES, beamX, easyTicks, orbitEase, type GameId, type Input, type Run, type Sim } from "./game/engine.mjs";
import { ALIEN_PIXELS } from "./art";
import { gameSfx as sfx, setArcadeMuted, startGameMusic, returnToFloorMusic } from "./arcadeAudio";
import { ARCADE_META, loadBests, saveBest } from "./arcadeMeta";
import { applySubmittedScore, refreshBoards } from "./walkin/boards";
import { PLAY_USD_LABEL, X_TAG, mintPassShareText, passTag, shortAddr, xIntentLink } from "./model";
import { ENABLED_ASSETS, SOON_ASSETS, mmss, useQuote, payWithWallet, usePretend } from "./pay";
import { useStore } from "./store";
import { creditBus } from "./creditBus";
import { ticketBus, useTickets } from "./ticketBus";
import { buySheet } from "./buySheet";

const STEP_MS = 1000 / 60;
type Phase = "ready" | "starting" | "play" | "dying" | "continue" | "paying" | "quickbuy" | "buymore" | "ending" | "results" | "error";
type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number; c: string; s: number };
type Popup = { x: number; y: number; text: string; life: number; c: string; big?: boolean };
type ArcadeResult = {
  game: GameId;
  gameName: string;
  score: number;
  skill: number;
  skillLabel: string;
  continues: number;
  tickets: number;
  baseTickets: number;
  holderBonus: number;
  bestCombo: number;
  closes: number;
  outcome: string;
  flagged: boolean;
  flagReason: string | null;
  pendingReview?: boolean;
  tierLine: string;
  newBest: boolean;
  shareId: string;
  rank: number | null;
  runId: string;
  date: string;
  wallet: string;
  holder: boolean;
  aliens: number;
  lucky?: boolean;
  ticketsTowardPass?: number;
  mintPassAwarded?: boolean;
  mintPassNo?: number;
  passShareId?: string;
};

/** Lucky-day pop-up (streak ticket). Copy approved by the owner Nov 11 2026; never mention odds or a guarantee. */
export const LUCKY_TEXT = "🎟️ Luck is on your side today! Streaks like this don't last forever, so use yours while it's hot.";
/** Mid-run ticket check cadence: at most one server check per this many ms while the run's skill is rising. */
const CHECK_MS = 2500;
/** Continue window: same in every cabinet. Visible countdown, and taps left over from the game are ignored at first. */
const CONT_SECONDS = 10;
const CONT_ARM_MS = 400;

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

let sprite: HTMLCanvasElement | null = null;
function alienSprite(): HTMLCanvasElement {
  if (sprite) return sprite;
  const c = document.createElement("canvas");
  c.width = 10;
  c.height = 10;
  const g = c.getContext("2d")!;
  for (const p of ALIEN_PIXELS) {
    g.fillStyle = p.c;
    g.fillRect(p.x, p.y, 1, 1);
  }
  sprite = c;
  return c;
}

const STARS = Array.from({ length: 70 }, (_, i) => ({ x: (i * 97) % W, y: (i * 61) % H, z: 1 + (i % 3), c: i % 7 === 0 ? "#ff148c" : i % 5 === 0 ? "#7dffc3" : "#f6f2f8" }));

export function Arcade() {
  const store = useStore();
  const game = (store.game in GAMES && !GAMES[store.game as GameId].hidden ? store.game : "stack") as GameId;
  const meta = ARCADE_META[game];
  const [phase, setPhase] = useState<Phase>("ready");
  const [hud, setHud] = useState({ score: 0, skill: 0, combo: 0, shields: 3, tick: 0 });
  const [offer, setOffer] = useState<{ id: string; left: number; score: number; skill: number; heat: number } | null>(null);
  const contDeadlineRef = useRef(0);
  const contShownRef = useRef(0);
  const [contArmed, setContArmed] = useState(true);
  const contDownRef = useRef(0);
  /** A Continue / End choice counts only from a fresh press that started after the pop-up armed (not the tap or hold that lost the run). */
  const freshPress = (e: React.MouseEvent) => {
    const armedAt = contShownRef.current + CONT_ARM_MS;
    if (performance.now() < armedAt) return false;
    if (e.detail === 0) return e.nativeEvent.isTrusted; // keyboard activation after the arm delay
    return contDownRef.current >= armedAt;
  };
  const [coins, setCoins] = useState(creditBus.get());
  useEffect(() => creditBus.on((n) => setCoins(n)), []);
  const [contBusy, setContBusy] = useState(false);
  const pretend = usePretend();
  const [contNote, setContNote] = useState("");
  const [result, setResult] = useState<ArcadeResult | null>(null);
  const [error, setError] = useState("");
  const [frame, setFrame] = useState({ w: 320, h: 480, scale: 2, sides: false });
  const [shareNote, setShareNote] = useState("");
  const [ticketHype, setTicketHype] = useState(0);
  const [lucky, setLucky] = useState(false);
  const [passParty, setPassParty] = useState(false);
  const tix = useTickets();
  const [tixBump, setTixBump] = useState(0);
  const crossedRef = useRef(false);
  const checkRef = useRef({ busy: false, at: 0, skill: 0 });
  // live $0.25 quote for a paid continue, fetched as soon as the continue offer shows
  const [contAsset, setContAsset] = useState(ENABLED_ASSETS[0]?.id || "ape-apechain");
  useEffect(() => {
    (window as unknown as { __setArcadePhase?: typeof setPhase }).__setArcadePhase = setPhase;
    return () => { delete (window as unknown as { __setArcadePhase?: typeof setPhase }).__setArcadePhase; };
  }, []);
  const contQuote = useQuote(1, store.profile.address, contAsset, "continue", phase === "paying");
  // one-tap quick buy (balance 0): 1 coin on the card, then the same instant Continue
  const buyQuote = useQuote(1, store.profile.address, contAsset, "credits", phase === "quickbuy");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const simRef = useRef<Sim | null>(null);
  const tokenRef = useRef("");
  const inputsRef = useRef<Input[]>([]);
  const timesRef = useRef<number[]>([]);
  const queueRef = useRef<string[]>([]);
  const lastTapRef = useRef(-99);
  const lastTapMsRef = useRef(0);
  const runOriginRef = useRef(0);
  const targetRef = useRef<{ x: number; y: number } | null>(null);
  const sentRef = useRef<{ x: number; y: number }>({ x: 80, y: 190 });
  const keysRef = useRef<Set<string>>(new Set());
  const rafRef = useRef(0);
  const lastRef = useRef(0);
  const accRef = useRef(0);
  const fx = useRef({ parts: [] as Particle[], pops: [] as Popup[], shake: 0, flash: 0, lv: 0, chops: [] as { x: number; y: number; w: number; vy: number; life: number }[] });
  const motionRef = useRef(store.motion);
  const phaseRef = useRef<Phase>("ready");
  const dragRef = useRef<{ id: number; sx: number; sy: number; tx: number; ty: number; t: number; type: string } | null>(null);

  motionRef.current = store.motion;
  phaseRef.current = phase;
  useEffect(() => setArcadeMuted(!store.sound), [store.sound]);

  // Unique in-game hype loop for this cabinet; floor theme returns on unmount/quit.
  // startGameMusic is idempotent for the same gameId — clicks / remounts must NOT rewind it.
  useEffect(() => {
    startGameMusic(game);
    return () => returnToFloorMusic();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game]);

  /* ---------- layout: portrait playfield, contain-fit, safe areas ---------- */
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const wide = r.width >= 900 && r.width / r.height > 1.25;
      const availW = wide ? r.width - 2 * 250 : r.width - 8;
      const scale = Math.max(1, Math.min(availW / W, (r.height - 8) / H));
      setFrame({ w: Math.floor(W * scale), h: Math.floor(H * scale), scale, sides: wide });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener("orientationchange", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("orientationchange", fit);
    };
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    c.width = Math.round(frame.w * dpr);
    c.height = Math.round(frame.h * dpr);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame]);

  /* ---------- rendering ---------- */
  const draw = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const g = c.getContext("2d");
    if (!g) return;
    const s = simRef.current;
    const k = c.width / W;
    const F = fx.current;
    const motion = motionRef.current;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = false;
    g.fillStyle = "#07060c";
    g.fillRect(0, 0, c.width, c.height);
    let sx = 0;
    let sy = 0;
    if (motion && F.shake > 0) {
      sx = (Math.random() - 0.5) * F.shake;
      sy = (Math.random() - 0.5) * F.shake;
    }
    g.setTransform(k, 0, 0, k, sx * k, sy * k);
    const t = s ? s.tick : performance.now() / 16;
    const speedMul = s && s.game === "runner" ? s.speed / 300 : 1;
    for (const st of STARS) {
      const y = s?.game === "pilot" ? st.y : (st.y + t * 0.12 * st.z * speedMul) % H;
      const x = s?.game === "pilot" ? (((st.x - t * 0.15 * st.z) % W) + W) % W : st.x;
      g.fillStyle = st.c;
      g.globalAlpha = 0.25 + st.z * 0.15;
      g.fillRect(Math.floor(x), Math.floor(y), 1, 1);
    }
    g.globalAlpha = 1;
    const img = alienSprite();
    const drawAlien = (cx: number, cy: number, size: number, blink = false) => {
      if (blink && Math.floor(t / 4) % 2 === 0) g.globalAlpha = 0.35;
      g.drawImage(img, 0, 0, 10, 10, Math.round(cx - size / 2), Math.round(cy - size / 2), size, size);
      g.globalAlpha = 1;
    };
    if (s) {
      if (s.game === "runner") {
        g.fillStyle = "#1c4a34";
        for (const lx of [60, 100]) for (let y = -8; y < H; y += 16) g.fillRect(lx, Math.floor(y + ((s.dist / FP) % 16)), 1, 8);
        for (const o of s.obs) {
          const x = [40, 80, 120][o.lane];
          const y = o.y / FP;
          if (o.type === 2) {
            g.fillStyle = Math.floor(t / 6) % 2 ? "#ffd24a" : "#fff3b0";
            g.fillRect(x - 3, y - 5, 6, 10);
            g.fillRect(x - 5, y - 3, 10, 6);
          } else if (o.type === 0) {
            g.fillStyle = "#ff148c";
            g.fillRect(x - 13, y - 4, 26, 8);
            g.fillStyle = "#5a0a32";
            g.fillRect(x - 13, y + 2, 26, 2);
          } else {
            g.fillStyle = "#8d8796";
            g.fillRect(x - 12, y - 16, 24, 22);
            g.fillStyle = "#c9c3d4";
            g.fillRect(x - 12, y - 16, 24, 3);
            g.fillStyle = "#ff148c";
            g.fillRect(x - 2, y - 9, 4, 4);
          }
        }
        const jt = s.jump;
        const lift = jt > 0 ? Math.round(Math.sin((jt / 34) * Math.PI) * 18) : 0;
        g.fillStyle = "rgba(0,0,0,.5)";
        g.fillRect(s.px / FP - 7, 207, 14, 3);
        if (s.dash > 0) {
          g.fillStyle = "rgba(255,20,140,.45)";
          g.fillRect(s.px / FP - 6, 206, 12, 22);
        }
        drawAlien(s.px / FP, 200 - lift, 18 + Math.round(lift / 6), s.invuln > 0);
        if (s.dashCd > 0) {
          g.fillStyle = "#1c4a34";
          g.fillRect(4, H - 6, 40, 3);
          g.fillStyle = "#7dffc3";
          g.fillRect(4, H - 6, Math.round(40 * (1 - s.dashCd / 90)), 3);
        }
      } else if (s.game === "catcher") {
        for (const o of s.obs) {
          const x = o.x / FP;
          const y = o.y / FP;
          if (o.kind === 1) {
            const j = motion ? (Math.random() - 0.5) * 2 : 0;
            g.fillStyle = "#ff148c";
            g.fillRect(x - 4 + j, y - 4, 8, 8);
            g.fillStyle = "#07060c";
            g.fillRect(x - 2 + j, y - 1, 4, 2);
            g.fillStyle = "#c9b6ff";
            g.fillRect(x + 3 + j, y - 5, 2, 2);
          } else {
            g.fillStyle = o.kind === 2 ? "#ffd24a" : "#7dffc3";
            g.fillRect(x - 3, y - 3, 6, 6);
            g.globalAlpha = 0.35;
            g.fillRect(x - 5, y - 5, 10, 10);
            g.globalAlpha = 1;
          }
        }
        drawAlien(s.px / FP, s.py / FP, 18, s.invuln > 0);
      } else if (s.game === "stack") {
        const n = s.blocks.length;
        const bh = 10;
        const topY = 92;
        const offset = Math.max(0, n - 1) * bh;
        const base = topY + offset;
        for (let i = Math.max(0, n - 18); i < n; i += 1) {
          const b = s.blocks[i];
          const y = base - i * bh;
          if (y > H + bh) continue;
          g.fillStyle = i % 2 ? "#146e46" : "#1f9d64";
          g.fillRect(b.x / FP, y, b.w / FP, bh - 1);
          g.fillStyle = "#7dffc3";
          g.fillRect(b.x / FP, y, b.w / FP, 1);
        }
        const cy = topY - bh;
        if (!s.dead) {
          g.fillStyle = s.combo >= 3 ? "#ffd24a" : "#ff148c";
          g.fillRect(s.x / FP, cy, s.w / FP, bh - 1);
          drawAlien(s.x / FP + s.w / FP / 2, cy - 9, 14);
        }
        for (const ch of F.chops) {
          g.globalAlpha = Math.max(0, ch.life / 40);
          g.fillStyle = "#ff148c";
          g.fillRect(ch.x, ch.y, ch.w, bh - 1);
        }
        g.globalAlpha = 1;
        const fm = s.fuseMax || 300;
        g.fillStyle = "#2a1020";
        g.fillRect(8, 8, W - 16, 3);
        g.fillStyle = s.fuse / fm > 0.7 ? "#ff148c" : "#ffd24a";
        g.fillRect(8, 8, Math.round((W - 16) * (1 - s.fuse / fm)), 3);
      } else if (s.game === "pilot") {
        for (const gt of s.gates) {
          const x = gt.x / FP;
          const cy = gt.cy / FP;
          const half = gt.gap / FP / 2;
          g.fillStyle = "#3b2a6b";
          g.fillRect(x - 10, 0, 20, cy - half);
          g.fillRect(x - 10, cy + half, 20, H - cy - half);
          g.fillStyle = "#c9b6ff";
          g.fillRect(x - 10, cy - half - 3, 20, 3);
          g.fillRect(x - 10, cy + half, 20, 3);
          g.fillStyle = gt.passed ? "#1f9d64" : "#ff148c";
          g.fillRect(x - 1, cy - 1, 2, 2);
        }
        if (s.vy < 0) {
          g.fillStyle = "#ffd24a";
          g.fillRect(32, s.y / FP + 4, 4, 3 + (t % 3));
        }
        drawAlien(40, s.y / FP, 16, s.invuln > 0);
        if (!s.armed) {
          g.font = '7px "Press Start 2P", monospace';
          g.textAlign = "center";
          g.fillStyle = "#c9b6ff";
          g.fillText("TAP TO THRUST", W / 2, 150);
        }
      } else if (s.game === "orbit") {
        const P0 = s.planets[s.cur];
        const camY = 170 - P0.y / FP;
        for (let i = Math.max(0, s.cur - 1); i < s.planets.length; i += 1) {
          const P = s.planets[i];
          const px = P.x / FP;
          const py = P.y / FP + camY;
          if (py < -30 || py > H + 30) continue;
          g.fillStyle = i === s.cur + 1 ? "#3d2a6e" : i < s.cur ? "#1a1430" : "#2b6b52";
          g.beginPath();
          g.arc(px, py, P.r, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = i === s.cur + 1 ? "#c9b6ff" : "#7dffc3";
          g.fillRect(px - P.r * 0.4, py - P.r * 0.5, 2, 2);
          if (i === s.cur + 1) {
            g.strokeStyle = "rgba(201,182,255,0.35)";
            g.setLineDash([2, 3]);
            g.beginPath();
            g.arc(px, py, P.r + s.p.g[6] + orbitEase(s), 0, Math.PI * 2);
            g.stroke();
            g.setLineDash([]);
          }
        }
        if (s.mode === 0) {
          const ang = (s.a / 4096) * Math.PI * 2;
          const rr = P0.r + 7;
          const ax = P0.x / FP + Math.cos(ang) * rr;
          const ay = P0.y / FP + camY + Math.sin(ang) * rr;
          g.strokeStyle = "rgba(255,210,74,0.35)";
          g.beginPath();
          g.moveTo(ax, ay);
          g.lineTo(ax + Math.cos(ang) * 26, ay + Math.sin(ang) * 26);
          g.stroke();
          if (!s.dead) drawAlien(ax, ay, 13);
        } else if (!s.dead) {
          g.fillStyle = "#ffd24a";
          g.fillRect(s.fx / FP - s.vx / FP * 2, s.fy / FP + camY - s.vy / FP * 2, 2, 2);
          drawAlien(s.fx / FP, s.fy / FP + camY, 13);
        }
        const fm = s.fuseMax || 420;
        g.fillStyle = "#2a1020";
        g.fillRect(8, 8, W - 16, 3);
        g.fillStyle = s.fuse / fm > 0.7 ? "#ff148c" : "#ffd24a";
        g.fillRect(8, 8, Math.round((W - 16) * (1 - s.fuse / fm)), 3);
      } else if (s.game === "beam") {
        g.font = '6px "Press Start 2P", monospace';
        g.textAlign = "center";
        g.fillStyle = "#c9b6ff";
        g.fillText("GRAB", W / 2, 24);
        drawAlien(W / 2, 40, 18);
        g.strokeStyle = "#ffd24a";
        g.strokeRect(W / 2 - 11, 29, 22, 22);
        // ship
        g.fillStyle = "#3b2a6b";
        g.fillRect(64, 70, 32, 8);
        g.fillStyle = "#c9b6ff";
        g.fillRect(72, 66, 16, 4);
        if (s.beamT > 0) {
          g.fillStyle = `rgba(125,255,195,${0.15 + s.beamT * 0.05})`;
          g.beginPath();
          g.moveTo(76, 78);
          g.lineTo(84, 78);
          g.lineTo(80 + s.hw / FP + 4, 206);
          g.lineTo(80 - s.hw / FP - 4, 206);
          g.fill();
        } else {
          g.fillStyle = "rgba(125,255,195,0.25)";
          g.fillRect(80 - s.hw / FP, 204, (s.hw / FP) * 2, 2);
        }
        g.fillStyle = "#1a1430";
        g.fillRect(0, 206, W, 2);
        for (let i = 0; i < 9; i += 1) {
          const x = beamX(s, i) / FP;
          if (x < -12 || x > W + 12) continue;
          if (i === s.target) {
            g.fillStyle = "rgba(255,210,74,0.3)";
            g.fillRect(x - 9, 187, 18, 18);
            drawAlien(x, 196, 15);
          } else {
            g.globalAlpha = 0.85;
            g.filter = "hue-rotate(140deg) saturate(0.6)";
            drawAlien(x, 196, 12);
            g.filter = "none";
            g.globalAlpha = 1;
          }
        }
        g.fillStyle = "#ff148c";
        g.font = '7px "Press Start 2P", monospace';
        g.textAlign = "left";
        g.fillText("♥".repeat(Math.max(0, s.shields)), 8, 228);
        const fm = s.fuseMax || 480;
        g.fillStyle = "#2a1020";
        g.fillRect(8, 8, W - 16, 3);
        g.fillStyle = s.fuse / fm > 0.7 ? "#ff148c" : "#ffd24a";
        g.fillRect(8, 8, Math.round((W - 16) * (1 - s.fuse / fm)), 3);
      } else if (s.game === "flip") {
        g.fillStyle = "#1f1840";
        g.fillRect(0, 34, W, 6);
        g.fillRect(0, 200, W, 6);
        g.fillStyle = "#3b2a6b";
        const ph = Math.floor(s.dist / FP) % 12;
        for (let x = -ph; x < W; x += 12) {
          g.fillRect(x, 40, 6, 1);
          g.fillRect(x, 199, 6, 1);
        }
        for (const o of s.obs) {
          const x = o.x / FP;
          const len = o.len / FP;
          g.fillStyle = "#ff148c";
          for (let k = 0; k + 6 <= len + 0.5; k += 6) {
            g.beginPath();
            if (o.side === 0) {
              g.moveTo(x + k, 200);
              g.lineTo(x + k + 3, 186);
              g.lineTo(x + k + 6, 200);
            } else {
              g.moveTo(x + k, 40);
              g.lineTo(x + k + 3, 54);
              g.lineTo(x + k + 6, 40);
            }
            g.fill();
          }
        }
        if (!s.dead) {
          g.save();
          if (s.side === 1) {
            g.translate(40, s.y / FP);
            g.scale(1, -1);
            g.translate(-40, -s.y / FP);
          }
          drawAlien(40, s.y / FP, 14, s.invuln > 0);
          g.restore();
        }
      }
    } else {
      drawAlien(W / 2, H / 2 + 20, 40);
    }
    if (s && s.hold && !s.dead) {
      g.fillStyle = "rgba(7,6,12,0.55)";
      const oy = s.game === "pilot" ? 150 : 100;
      g.fillRect(0, oy, W, 34);
      g.font = '8px "Press Start 2P", monospace';
      g.textAlign = "center";
      g.fillStyle = Math.floor(t / 20) % 2 ? "#7dffc3" : "#f6f2f8";
      g.fillText("TAP WHEN READY", W / 2, oy + 16);
      g.font = '5px "Press Start 2P", monospace';
      g.fillStyle = "#c9b6ff";
      g.fillText(`score and ${GAMES[s.game].skillLabel} kept`, W / 2, oy + 28);
    }
    for (const p of F.parts) {
      g.globalAlpha = Math.max(0, p.life / p.max);
      g.fillStyle = p.c;
      g.fillRect(Math.round(p.x), Math.round(p.y), p.s, p.s);
    }
    g.globalAlpha = 1;
    g.textAlign = "center";
    for (const p of F.pops) {
      g.globalAlpha = Math.min(1, p.life / 20);
      let size = p.big ? 9 : 7;
      g.font = `${size}px "Press Start 2P", monospace`;
      while (size > 4 && g.measureText(p.text).width > W - 10) {
        size -= 1;
        g.font = `${size}px "Press Start 2P", monospace`;
      }
      p.x = Math.max(g.measureText(p.text).width / 2 + 4, Math.min(W - g.measureText(p.text).width / 2 - 4, p.x));
      g.fillStyle = "#07060c";
      g.fillText(p.text, p.x + 1, p.y + 1);
      g.fillStyle = p.c;
      g.fillText(p.text, p.x, p.y);
    }
    g.globalAlpha = 1;
    if (F.flash > 0) {
      g.fillStyle = `rgba(255,20,140,${F.flash / 30})`;
      g.fillRect(0, 0, W, H);
    }
  }, []);

  /* ---------- fx ---------- */
  const burst = (x: number, y: number, c: string, n: number) => {
    const count = motionRef.current ? n : Math.ceil(n / 3);
    for (let i = 0; i < count; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const v = 0.5 + Math.random() * 2;
      fx.current.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.5, life: 24 + Math.random() * 16, max: 40, c, s: Math.random() < 0.3 ? 2 : 1 });
    }
  };
  const pop = (x: number, y: number, text: string, c = "#f6f2f8", big = false) => {
    fx.current.pops.push({ x: Math.max(24, Math.min(W - 24, x)), y, text, life: big ? 70 : 45, c, big });
  };
  const buzz = (ms: number) => {
    try {
      if (motionRef.current) navigator.vibrate?.(ms);
    } catch {
      /* no haptics */
    }
  };

  const handleEvents = (s: Sim) => {
    const F = fx.current;
    const stackY = (y: number) => (s.game === "stack" ? 82 : s.game === "orbit" ? 120 : y);
    for (const e of s.events) {
      const y = stackY(e.y);
      switch (e.k) {
        case "shard":
        case "catch":
        case "gold":
        case "gate":
          if (e.k === "gate") sfx.gate(s.combo);
          else sfx.coin(s.combo);
          burst(e.x, y, e.k === "gold" ? "#ffd24a" : e.k === "gate" ? "#c9b6ff" : "#7dffc3", 10);
          pop(e.x, y - 8, `+${e.v}`, "#7dffc3");
          if (s.combo > 0 && s.combo % 5 === 0) {
            pop(W / 2, 60, `COMBO x${s.combo}`, "#ffd24a", true);
            buzz(15);
          }
          break;
        case "close":
          sfx.close();
          pop(e.x, y - 16, "CLOSE!", "#7dffc3");
          buzz(8);
          break;
        case "perfect":
          sfx.perfect(s.combo);
          burst(e.x, y, "#ffd24a", 18);
          pop(e.x, y - 14, s.combo > 1 ? `PERFECT x${s.combo}` : "PERFECT", "#ffd24a", s.combo >= 3);
          buzz(12);
          break;
        case "place":
          sfx.place();
          if (s.chop) F.chops.push({ x: s.chop.x / FP, y: 82, w: s.chop.w / FP, vy: 0, life: 40 });
          break;
        case "smash":
          burst(e.x, y, "#ff148c", 14);
          pop(e.x, y - 12, "SMASH", "#ff148c");
          break;
        case "hit":
          sfx.hit();
          F.shake = 6;
          F.flash = 10;
          burst(e.x, y, "#ff148c", 16);
          pop(e.x, y - 10, e.v > 0 ? `SHIELD ${e.v}` : "NO SHIELDS", "#ff148c");
          buzz(60);
          break;
        case "die":
          sfx.die();
          F.shake = 10;
          F.flash = 22;
          burst(e.x, y, "#ff148c", 30);
          if (s.chop) F.chops.push({ x: s.chop.x / FP, y: 82, w: s.chop.w / FP, vy: 0, life: 40 });
          buzz(120);
          break;
        case "jump":
          sfx.jump();
          break;
        case "dash":
          sfx.dash();
          break;
        case "thrust":
          sfx.thrust();
          burst(36, e.y + 6, "#ffd24a", 3);
          break;
        case "fuse":
          pop(W / 2, 40, "FUSE DROP", "#ff148c");
          break;
        case "drop":
          pop(e.x, H - 14, "combo lost", "#8d8796");
          break;
        case "ready":
          pop(W / 2, 110, "GO!", "#7dffc3", true);
          break;
        case "revive":
          sfx.revive();
          burst(W / 2, H / 2, "#7dffc3", 30);
          pop(W / 2, 90, "BACK IN THE RUN", "#7dffc3", true);
          F.lv = 0;
          break;
        default:
          break;
      }
    }
    if (s.tick === easyTicks(s)) {
      pop(W / 2, 100, "SIGNAL SURGE", "#ff148c", true);
      F.shake = 4;
    }
  };

  const stepFx = () => {
    const F = fx.current;
    for (const p of F.parts) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.06;
      p.life -= 1;
    }
    F.parts = F.parts.filter((p) => p.life > 0).slice(-260);
    for (const p of F.pops) {
      p.y -= 0.35;
      p.life -= 1;
    }
    F.pops = F.pops.filter((p) => p.life > 0).slice(-14);
    for (const ch of F.chops) {
      ch.vy += 0.25;
      ch.y += ch.vy;
      ch.life -= 1;
    }
    F.chops = F.chops.filter((c) => c.life > 0);
    if (F.shake > 0) F.shake = Math.max(0, F.shake - 0.5);
    if (F.flash > 0) F.flash -= 1;
  };

  /* ---------- mid-run ticket hype (server-confirmed; the line itself never reaches the browser) ---------- */
  const celebrateTicket = () => {
    if (crossedRef.current) return;
    crossedRef.current = true;
    const c = "#ffd84a";
    burst(W / 2, 120, c, 60);
    burst(W / 2 - 40, 140, "#7cf7ff", 24);
    burst(W / 2 + 40, 140, "#ff7ad9", 24);
    fx.current.flash = Math.max(fx.current.flash, 8);
    buzz(60);
    try {
      sfx.ticket();
    } catch {
      /* audio optional */
    }
    setTixBump(1);
    setTicketHype(Date.now());
    window.setTimeout(() => setTicketHype(0), 1900);
  };
  const maybeCheck = (s: Sim) => {
    const c = checkRef.current;
    if (crossedRef.current || c.busy || !tokenRef.current) return;
    if (!(s.skill > c.skill) || performance.now() - c.at < CHECK_MS) return;
    c.busy = true;
    c.at = performance.now();
    c.skill = s.skill;
    const token = tokenRef.current;
    void post("/api/arcade/check", { token, inputs: inputsRef.current.slice(), times: timesRef.current.slice(), endTick: s.tick })
      .then(({ status, data }) => {
        if (status === 200 && data?.ticket === true && token === tokenRef.current && phaseRef.current === "play") celebrateTicket();
      })
      .catch(() => {})
      .finally(() => {
        c.busy = false;
      });
  };

  /* ---------- simulation loop ---------- */
  const tickOnce = () => {
    const s = simRef.current!;
    const acts: Input[] = [];
    if (s.game === "catcher") {
      const keys = keysRef.current;
      if (keys.size) {
        const base = targetRef.current || { x: s.px / FP, y: s.py / FP };
        let { x, y } = base;
        if (keys.has("l")) x -= 3;
        if (keys.has("r")) x += 3;
        if (keys.has("u")) y -= 3;
        if (keys.has("d")) y += 3;
        targetRef.current = { x: Math.max(0, Math.min(W, x)), y: Math.max(40, Math.min(H - 6, y)) };
      }
      const tg = targetRef.current;
      if (tg) {
        const last = sentRef.current;
        let x = Math.round(tg.x);
        let y = Math.round(tg.y);
        x = last.x + Math.max(-30, Math.min(30, x - last.x));
        y = last.y + Math.max(-30, Math.min(30, y - last.y));
        x = Math.max(0, Math.min(W, x));
        y = Math.max(0, Math.min(H, y));
        if (x !== last.x || y !== last.y) {
          acts.push([s.tick, "M", x, y]);
          sentRef.current = { x, y };
        }
      }
    } else if (queueRef.current.length && s.tick - lastTapRef.current >= s.p.tap) {
      const a = queueRef.current.shift()!;
      acts.push([s.tick, a]);
      lastTapRef.current = s.tick;
    }
    if (queueRef.current.length > 3) queueRef.current.splice(0, queueRef.current.length - 3);
    const origin = runOriginRef.current || performance.now();
    for (const a of acts) {
      inputsRef.current.push(a);
      if (a[1] !== "M") timesRef.current.push(Math.round(performance.now() - origin));
    }
    stepSim(s, acts);
    handleEvents(s);
    stepFx();
  };

  const loop = useCallback((now: number) => {
    const s = simRef.current;
    if (!s || phaseRef.current !== "play") return;
    const dt = Math.min(2000, now - lastRef.current);
    lastRef.current = now;
    accRef.current += dt;
    let n = 0;
    while (accRef.current >= STEP_MS && n < 240) {
      accRef.current -= STEP_MS;
      n += 1;
      tickOnce();
      if (s.dead) break;
    }
    draw();
    setHud({ score: s.score, skill: s.skill, combo: s.combo, shields: s.shields ?? 0, tick: s.tick });
    if (!s.dead) maybeCheck(s);
    if (s.dead) {
      void onDeath();
      return;
    }
    rafRef.current = requestAnimationFrame(loop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // idle fx animation when not playing
  useEffect(() => {
    if (phase === "play") return;
    let id = 0;
    const idle = () => {
      stepFx();
      draw();
      id = requestAnimationFrame(idle);
    };
    id = requestAnimationFrame(idle);
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const resumeLoop = () => {
    lastRef.current = performance.now();
    accRef.current = 0;
    phaseRef.current = "play";
    setPhase("play");
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(loop);
  };

  const start = async () => {
    if (phaseRef.current !== "ready") return;
    sfx.unlock();
    setPhase("starting");
    phaseRef.current = "starting";
    const { status, data } = await post("/api/arcade/start", {
      game,
      holder: store.profile.holder,
      aliens: store.profile.aliens,
      wallet: store.profile.address,
      bestScore: loadBests()[game] || 0,
    }).catch(() => ({ status: 0, data: {} as Record<string, string> }));
    if (status !== 200) {
      setError(data.error || "Could not reach the signal server.");
      setPhase("error");
      return;
    }
    tokenRef.current = data.token;
    if (Number.isFinite(Number(data.credits))) creditBus.set(Number(data.credits), "arcade");
    if (Number.isFinite(Number(data.ticketsTowardPass))) ticketBus.set(Number(data.ticketsTowardPass));
    simRef.current = createSim(game, data.run as unknown as Run);
    (window as unknown as { __arcSim?: Sim }).__arcSim = simRef.current;
    inputsRef.current = [];
    timesRef.current = [];
    queueRef.current = [];
    lastTapRef.current = -99;
    lastTapMsRef.current = 0;
    runOriginRef.current = performance.now();
    targetRef.current = null;
    sentRef.current = { x: 80, y: 190 };
    fx.current = { parts: [], pops: [], shake: 0, flash: 0, lv: 0, chops: [] };
    crossedRef.current = false;
    checkRef.current = { busy: false, at: performance.now(), skill: 0 };
    setTicketHype(0);
    setLucky(false);
    setPassParty(false);
    setTixBump(0);
    pop(W / 2, 100, "GO!", meta.color, true);
    resumeLoop();
  };

  const onDeath = async () => {
    const s = simRef.current!;
    // the Continue pop-up shows instantly; the offer (server replay) fills in behind it
    setContNote("");
    setOffer({ id: "", left: CONT_SECONDS, score: s.score, skill: s.skill, heat: -1 });
    contShownRef.current = performance.now();
    contDeadlineRef.current = 0;
    queueRef.current = [];
    contDownRef.current = 0;
    (document.activeElement as HTMLElement | null)?.blur?.();
    setContArmed(false);
    window.setTimeout(() => setContArmed(true), CONT_ARM_MS);
    // a run with nothing to save never gets a Continue: don't flash the pop-up, go straight to the result
    const saveable = Number(s.score) > 0 || Number(s.skill) > 0;
    setPhase(saveable ? "continue" : "ending");
    phaseRef.current = "dying";
    const { status, data } = await post("/api/arcade/die", { token: tokenRef.current, inputs: inputsRef.current, times: timesRef.current, endTick: s.tick }).catch(() => ({ status: 0, data: {} as any }));
    if (status !== 200) {
      setError(data.error || "The server could not replay this run.");
      setPhase("error");
      return;
    }
    tokenRef.current = data.token;
    if (data.ticket === true) celebrateTicket();
    if (data.phase === "done") {
      finishWith(data.result);
      return;
    }
    if (!data.continueOffer || (!(Number(data.score) > 0) && !(Number(data.skill) > 0))) {
      // 0-point run: never offer a paid Continue, go straight to the result
      void endRun();
      return;
    }
    // the countdown starts when the offer is live, and never runs shorter than CONT_SECONDS in any cabinet
    contDeadlineRef.current = Date.now() + CONT_SECONDS * 1000;
    setOffer({ id: data.continueOffer, left: CONT_SECONDS, score: data.score, skill: data.skill, heat: Math.max(0, Math.min(3, Number(data.heat) || 0)) });
    phaseRef.current = "continue";
    setPhase("continue");
  };

  // continue countdown: wall-clock deadline (a re-render or a busy tap never shortens it); paused while a coin is going in
  useEffect(() => {
    if (phase !== "continue" || !offer?.id) return;
    let lastLeft = CONT_SECONDS;
    const id = window.setInterval(() => {
      if (contBusy || payingRef.current) {
        contDeadlineRef.current = Math.max(contDeadlineRef.current, Date.now() + 3000);
        return;
      }
      const left = Math.max(0, Math.ceil((contDeadlineRef.current - Date.now()) / 1000));
      if (left !== lastLeft) {
        lastLeft = left;
        if (left > 0) sfx.tick();
        setOffer((o) => (o ? { ...o, left } : o));
      }
      if (left <= 0 && phaseRef.current === "continue") {
        window.clearInterval(id);
        void endRun();
      }
    }, 200);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, !!offer?.id, contBusy]);

  const payingRef = useRef(false);
  const payContinue = async () => {
    if (!offer || payingRef.current) return; // a double tap can't spend the quote twice
    const qt = contQuote.token;
    if (!qt) return;
    payingRef.current = true;
    try { await payContinueWith(qt); } finally { payingRef.current = false; }
  };
  /** One tap: 1 coin from the server ledger, the run resumes. No coin → quick buy. Not signed in → the old checkout. */
  const continueWithCoin = async () => {
    if (performance.now() - contShownRef.current < CONT_ARM_MS) return; // a leftover game tap, not a choice
    if (!offer?.id || payingRef.current) return; // double tap: one request; the server also pays each offer once
    if (creditBus.get() < 1) {
      setPhase("quickbuy");
      return;
    }
    payingRef.current = true;
    setContBusy(true);
    try {
      const pay = await post("/api/arcade/continue-pay", { token: tokenRef.current, offerId: offer.id, useCredit: true }).catch(() => ({ status: 0, data: {} as any }));
      if (pay.status === 402 && pay.data?.reason === "credits") {
        creditBus.set(Number(pay.data.credits) || 0, "arcade");
        setPhase("quickbuy");
        return;
      }
      if (pay.status === 403 && !pay.data?.reason) {
        setPhase("paying"); // not signed in with this wallet: pay this Continue at the checkout
        return;
      }
      if (pay.status !== 200) {
        setContNote(pay.data?.error || "Continue didn't go through. Tap again.");
        return;
      }
      if (Number.isFinite(Number(pay.data.credits))) creditBus.set(Number(pay.data.credits), "arcade");
      tokenRef.current = pay.data.token;
      await resumeAfterPay();
    } finally {
      payingRef.current = false;
      setContBusy(false);
    }
  };
  const quickBuy = async () => {
    if (payingRef.current || !buyQuote.token || !buyQuote.quote) return; // double tap: one wallet request, one tx
    payingRef.current = true;
    setContBusy(true);
    setContNote("");
    let ok = false;
    try {
      const paid = await payWithWallet(buyQuote.quote, buyQuote.token, store.profile.address, setContNote).catch((e) => ({ status: 0, data: { error: (e as Error)?.message || "Payment failed.", notSent: true } as { error?: string; credits?: number; notSent?: boolean } }));
      const pd = paid.data as { error?: string; credits?: number; notSent?: boolean };
      if (!pd.notSent && paid.status !== 202) buyQuote.consume();
      if (paid.status !== 200) {
        setContNote(pd.error || "Payment could not be verified.");
        return;
      }
      setContNote("");
      creditBus.set(creditBus.get() + (Number((paid.data as { credits?: number }).credits) || 1), "arcade");
      ok = true;
    } finally {
      payingRef.current = false;
      setContBusy(false);
    }
    if (ok) {
      setPhase("continue");
      await continueWithCoin();
    }
  };
  /** Buy more (Nov 12): the coin pack picker opens over the paused run; the Continue offer stays on hold
   *  server-side (180 s), and coming back re-arms the pop-up with a fresh countdown and a fresh-tap Continue. */
  const openBuyMore = () => {
    if (!offer?.id || payingRef.current || contBusy) return;
    setContNote("");
    phaseRef.current = "buymore";
    setPhase("buymore");
  };
  const backFromBuyMore = (got = 0) => {
    if (got > 0) creditBus.set(creditBus.get() + got, "arcade");
    contShownRef.current = performance.now();
    contDownRef.current = 0;
    setContArmed(false);
    window.setTimeout(() => setContArmed(true), CONT_ARM_MS);
    contDeadlineRef.current = Date.now() + CONT_SECONDS * 1000;
    setOffer((o) => (o ? { ...o, left: CONT_SECONDS } : o));
    setContNote(got > 0 ? `+${got} coin${got === 1 ? "" : "s"} added. Tap Continue.` : "");
    phaseRef.current = "continue";
    setPhase("continue");
  };
  const resumeAfterPay = async () => {
    const res = await post("/api/arcade/continue", { token: tokenRef.current });
    if (res.status !== 200) {
      setError(res.data.error || "Continue was refused.");
      setPhase("error");
      return;
    }
    tokenRef.current = res.data.token;
    const s = simRef.current!;
    revive(s);
    handleEvents(s);
    queueRef.current = [];
    setOffer(null);
    resumeLoop();
  };
  const payContinueWith = async (qt: string) => {
    if (!offer || !contQuote.quote) return;
    setContNote("");
    const paid = await payWithWallet(contQuote.quote, qt, store.profile.address, setContNote).catch((e) => ({ status: 0, data: { error: (e as Error)?.message || "Payment failed.", notSent: true } as { error?: string; receiptToken?: string; notSent?: boolean } }));
    const pd = paid.data as { error?: string; receiptToken?: string; notSent?: boolean };
    if (pd.notSent) { setContNote(pd.error || "Nothing was sent."); return; } // still on the checkout: tap Confirm again
    if (paid.status !== 202) contQuote.consume(); // the next Continue always locks a fresh quote
    if (paid.status !== 200 || !pd.receiptToken) {
      setError(pd.error || "Payment could not be verified.");
      setPhase("error");
      return;
    }
    setContNote("");
    setPhase("ending");
    const pay = await post("/api/arcade/continue-pay", { token: tokenRef.current, offerId: offer.id, receiptToken: pd.receiptToken });
    if (pay.status !== 200) {
      setError(pay.data.error || "Payment was not accepted.");
      setPhase("error");
      return;
    }
    tokenRef.current = pay.data.token;
    const res = await post("/api/arcade/continue", { token: tokenRef.current });
    if (res.status !== 200) {
      setError(res.data.error || "Continue was refused.");
      setPhase("error");
      return;
    }
    tokenRef.current = res.data.token;
    const s = simRef.current!;
    revive(s);
    handleEvents(s);
    queueRef.current = [];
    setOffer(null);
    resumeLoop();
  };

  const endRun = async () => {
    const s = simRef.current;
    if (!s || ["ending", "results"].includes(phaseRef.current)) return;
    cancelAnimationFrame(rafRef.current);
    setPhase("ending");
    phaseRef.current = "ending";
    const { status, data } = await post("/api/arcade/end", { token: tokenRef.current, inputs: inputsRef.current, times: timesRef.current, endTick: Math.max(1, s.tick), claimedScore: s.score }).catch(() => ({ status: 0, data: {} as any }));
    if (status !== 200) {
      setError(data.error || "The server could not replay this run.");
      setPhase("error");
      return;
    }
    finishWith(data.result);
  };

  const finishWith = (r: ArcadeResult) => {
    fx.current.pops = [];
    setResult(r);
    setTixBump(0);
    if (Number.isFinite(Number(r.ticketsTowardPass))) ticketBus.set(Number(r.ticketsTowardPass) % 5);
    setPassParty(Boolean(r.mintPassAwarded) && !r.flagged);
    setLucky(Boolean(r.lucky) && !r.flagged);
    setOffer(null);
    setPhase("results");
    phaseRef.current = "results";
    saveBest(r.game, r.flagged ? 0 : r.score);
    applySubmittedScore({
      game: r.game,
      score: r.score,
      flagged: r.flagged,
      name: shortAddr(r.wallet || store.profile.address || ""),
      alien: !!r.holder,
    });
    void refreshBoards(true);
    store.finishRun(
      {
        rounds: r.skill,
        score: r.score,
        timing: r.score,
        baseTickets: r.baseTickets,
        holderBonus: r.holderBonus,
        awarded: r.tickets,
        capped: false,
        outcome: r.flagged ? "unstable" : "lose",
        flagged: r.flagged,
        bestStreak: r.bestCombo,
        phase: r.gameName,
        shareId: r.shareId,
        rank: r.rank ?? 0,
        nearMiss: false,
        wallet: r.wallet,
        aliens: r.aliens,
        holder: r.holder,
        date: r.date,
        runId: r.runId,
        tickets: r.tickets,
        signals: r.skill,
        nextGap: 0,
        signalsGap: 0,
        tierLine: r.tierLine,
        nextTier: null,
        topTier: false,
        newBest: r.newBest,
        previousBest: 0,
        continues: r.continues,
      },
      false,
    );
  };

  const again = () => {
    setLucky(false);
    setPassParty(false);
    store.beginRun("paid");
    setResult(null);
    setError("");
    simRef.current = null;
    setHud({ score: 0, skill: 0, combo: 0, shields: 3, tick: 0 });
    setPhase("ready");
    phaseRef.current = "ready";
  };

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  /* ---------- input ---------- */
  const trusted = (e: { isTrusted?: boolean; nativeEvent?: { isTrusted?: boolean } }) => {
    const n = e.nativeEvent;
    if (n && typeof n.isTrusted === "boolean") return n.isTrusted;
    return e.isTrusted !== false;
  };
  const queue = (a: string, ev?: { isTrusted?: boolean; nativeEvent?: { isTrusted?: boolean } }) => {
    if (ev && !trusted(ev)) return;
    if (phaseRef.current === "ready") {
      void start();
      return;
    }
    if (phaseRef.current !== "play") return;
    const cap = Math.max(8, Number((simRef.current?.p as { rate?: number } | undefined)?.rate) || 12);
    const now = performance.now();
    if (now - lastTapMsRef.current < 1000 / cap) return;
    lastTapMsRef.current = now;
    queueRef.current.push(a);
  };

  useEffect(() => {
    const map: Record<string, string> = {};
    const onDown = (e: KeyboardEvent) => {
      if (!trusted(e)) return;
      const k = e.key;
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " "].includes(k)) e.preventDefault();
      if (game === "catcher") {
        const dir = ({ ArrowLeft: "l", a: "l", A: "l", ArrowRight: "r", d: "r", D: "r", ArrowUp: "u", w: "u", W: "u", ArrowDown: "d", s: "d", S: "d" } as Record<string, string>)[k];
        if (dir) keysRef.current.add(dir);
        if (phaseRef.current === "ready" && (dir || k === " " || k === "Enter")) void start();
        return;
      }
      if (e.repeat) return;
      if (game === "runner") {
        const a = ({ ArrowLeft: "L", a: "L", A: "L", ArrowRight: "R", d: "R", D: "R", ArrowUp: "J", w: "J", W: "J", " ": "J", ArrowDown: "D", s: "D", S: "D", Shift: "D" } as Record<string, string>)[k];
        if (a) queue(a, e);
      } else if ([" ", "Enter", "ArrowUp", "w", "W"].includes(k)) queue("T", e);
    };
    const onUp = (e: KeyboardEvent) => {
      if (!trusted(e)) return;
      const dir = ({ ArrowLeft: "l", a: "l", A: "l", ArrowRight: "r", d: "r", D: "r", ArrowUp: "u", w: "u", W: "u", ArrowDown: "d", s: "d", S: "d" } as Record<string, string>)[e.key];
      if (dir) keysRef.current.delete(dir);
    };
    void map;
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game]);

  const toWorld = (cx: number, cy: number) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: ((cx - r.left) / r.width) * W, y: ((cy - r.top) / r.height) * H };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!trusted(e)) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (phaseRef.current === "ready") {
      void start();
      return;
    }
    if (phaseRef.current !== "play") return;
    const s = simRef.current!;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    if (game === "catcher") {
      const cur = targetRef.current || { x: s.px / FP, y: s.py / FP };
      dragRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, tx: cur.x, ty: cur.y, t: performance.now(), type: e.pointerType };
      return;
    }
    if (game === "runner") {
      dragRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, tx: 0, ty: 0, t: performance.now(), type: e.pointerType };
      return;
    }
    queue("T", e);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!trusted(e)) return;
    if (game !== "catcher" || phaseRef.current !== "play") return;
    const d = dragRef.current;
    if (d && d.id === e.pointerId) {
      const k = 1.5 / frame.scale;
      targetRef.current = {
        x: Math.max(0, Math.min(W, d.tx + (e.clientX - d.sx) * k)),
        y: Math.max(40, Math.min(H - 6, d.ty + (e.clientY - d.sy) * k)),
      };
    } else if (e.pointerType === "mouse") {
      const w = toWorld(e.clientX, e.clientY);
      targetRef.current = { x: Math.max(0, Math.min(W, w.x)), y: Math.max(40, Math.min(H - 6, w.y)) };
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!trusted(e)) return;
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    if (game !== "runner") return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    const th = 22;
    if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > th) queue(dy < 0 ? "J" : "D", e);
    else if (Math.abs(dx) > th) queue(dx < 0 ? "L" : "R", e);
    else {
      const w = toWorld(e.clientX, e.clientY);
      queue(w.x < W / 2 ? "L" : "R", e);
    }
  };

  /* ---------- UI ---------- */
  const label = GAMES[game].skillLabel;
  const bests = loadBests();
  const myBest = bests[game] || 0;
  const rows = myBest ? [{ name: "You", v: myBest }] : [];
  const shareUrl = result ? `${location.origin}/s/${encodeURIComponent(result.shareId)}` : "";
  const shareText = result
    ? `${result.gameName}: ${result.score} pts${result.continues ? ` (${result.continues} continue${result.continues === 1 ? "" : "s"})` : ""}, ${result.skill} ${result.skillLabel}. ${result.tickets ? `${result.tickets} Mint Pass ticket${result.tickets === 1 ? "" : "s"}. ` : ""}Beat that in The Unknowns arcade ${X_TAG}`
    : "";

  const shareImage = async () => {
    if (!result) return;
    try {
      const blob = await (await fetch(`/api/card/${encodeURIComponent(result.shareId)}.png`)).blob();
      const file = new File([blob], `unknowns-${result.game}-${result.score}.png`, { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text: `${shareText} ${shareUrl}` });
        setShareNote("Shared.");
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = file.name;
        a.click();
        setShareNote("Card saved. Attach it to your post.");
      }
    } catch {
      setShareNote("Could not share the image here.");
    }
  };

  return (
    <div className="arcade" data-game={game} data-phase={phase} data-testid="arcade">
      <header className="arc-hud">
        <button type="button" className="arc-btn" aria-label="Quit run" data-testid="arc-quit" onClick={() => (phase === "play" ? void endRun() : phase === "results" || phase === "ready" || phase === "error" ? store.setScreen("home") : undefined)}>
          ✕
        </button>
        <div className="arc-score">
          <span className="arc-game">
            {meta.name}
            <i className={`arc-tix${tixBump ? " bump" : ""}`} data-testid="arc-tix" aria-label="Tickets toward your Mint Pass">
              🎟️ {Math.min(5, tix + tixBump)}/5
            </i>
          </span>
          <strong data-testid="arc-score">{hud.score}</strong>
          <span className="arc-sub">
            {hud.skill} {label}
            {game === "catcher" ? ` · ${"♥".repeat(Math.max(0, hud.shields))}` : ""}
            {hud.combo >= 2 ? ` · x${hud.combo}` : ""}
          </span>
        </div>
        <button type="button" className={`arc-btn${store.sound ? "" : " off"}`} aria-label={store.sound ? "Mute" : "Unmute"} aria-pressed={!store.sound} data-testid="arc-mute" onClick={store.toggleSound}>
          {store.sound ? "♪" : "×♪"}
        </button>
        <button type="button" className={`arc-btn${store.motion ? "" : " off"}`} aria-label="Reduced motion" aria-pressed={!store.motion} data-testid="arc-motion" onClick={store.toggleMotion}>
          {store.motion ? "≋" : "—"}
        </button>
      </header>
      <div className="arc-stage" ref={stageRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        {frame.sides ? (
          <aside className="arc-side left">
            <p className="kicker">{meta.name}</p>
            <p>{meta.lore}</p>
            <p className="arc-keys">{meta.keys}</p>
            <p className="arc-dim">Easy first 20 seconds. Then the signal surges.</p>
          </aside>
        ) : null}
        <canvas ref={canvasRef} className="arc-canvas" style={{ width: frame.w, height: frame.h }} data-testid="arc-canvas" />
        {frame.sides ? (
          <aside className="arc-side right">
            <p className="kicker">{meta.name} board</p>
            <ol className="arc-board">
              {!rows.length ? <li className="arc-board-empty"><span>Be the first</span></li> : null}
              {rows.map((r, i) => (
                <li key={r.name + i} className={r.name === "You" ? "me" : ""}>
                  <span>{r.name}</span>
                  <b>{r.v}</b>
                </li>
              ))}
            </ol>
            <p className="arc-dim">Your best is saved in this browser.</p>
          </aside>
        ) : null}

        {phase === "ready" || phase === "starting" ? (
          <div className="arc-modal" data-testid="arc-ready">
            <p className="kicker" style={{ color: meta.color }}>{meta.name}</p>
            <h2>{meta.tag}</h2>
            <p className="arc-how">{matchMedia("(pointer: coarse)").matches ? meta.touch : meta.keys}</p>
            <p className="arc-freemint" data-testid="arc-freemint">5 tickets = 1 Mint Pass = FREE MINT</p>
            <button type="button" className="btn" data-testid="arc-start" onClick={() => void start()} disabled={phase === "starting"}>
              {phase === "starting" ? "Tuning…" : "Tap to start"}
            </button>
          </div>
        ) : null}

        {phase === "continue" && offer ? (
          <div className={`arc-modal arc-cont heat-${Math.max(0, offer.heat)}${contArmed ? "" : " arming"}`} data-testid="arc-continue" data-heat={offer.heat} data-armed={contArmed ? "1" : "0"}>
            <div className="arc-cont-burst" aria-hidden="true" />
            <p className="kicker arc-cont-kick">{offer.heat >= 3 ? "So close!" : offer.heat === 2 ? "Getting hot!" : offer.heat === 1 ? "Warming up!" : "Don't stop now!"}</p>
            <h2 className="arc-cont-title">Keep your run alive</h2>
            <p className="arc-how arc-cont-sub">
              {offer.score} pts · {offer.skill} {label} · every life adds up
            </p>
            <button
              type="button"
              className="btn arc-cont-btn"
              data-testid="arc-continue-btn"
              disabled={!offer.id || contBusy}
              onPointerDown={() => (contDownRef.current = performance.now())}
              onClick={(e) => {
                if (freshPress(e)) void continueWithCoin();
              }}
            >
              <img className="btn-coin" src="/coins/coin_gold.gif" alt="" />
              {!offer.id ? "Continue…" : contBusy ? "Inserting coin…" : coins > 0 ? `Continue · 1 coin (${coins} left)` : `Continue · ${PLAY_USD_LABEL}`}
            </button>
            {offer.id ? <p className="arc-cont-timer" data-testid="arc-cont-timer">{offer.left}s</p> : null}
            {contNote ? <p className={/added/.test(contNote) ? "arc-cont-added" : "warn"} data-testid="arc-cont-note">{contNote}</p> : null}
            {store.profile.address && buySheet.C ? (
              <button
                type="button"
                className={`btn arc-buymore${coins > 0 ? " ghost" : " hot"}`}
                data-testid="arc-buymore"
                disabled={!offer.id || contBusy}
                onPointerDown={() => (contDownRef.current = performance.now())}
                onClick={(e) => {
                  if (freshPress(e)) openBuyMore();
                }}
              >
                <img className="btn-coin" src="/coins/coin_gold.gif" alt="" />
                Buy more
              </button>
            ) : null}
            <button type="button" className="btn ghost" data-testid="arc-end" disabled={!offer.id || contBusy} onPointerDown={() => (contDownRef.current = performance.now())} onClick={(e) => { if (freshPress(e)) void endRun(); }}>
              End run
            </button>
          </div>
        ) : null}

        {phase === "buymore" && offer ? (
          <div className="arc-modal arc-buy" data-testid="arc-buymore-sheet">
            <p className="kicker arc-cont-kick">Run on hold</p>
            {buySheet.C ? (
            <buySheet.C
              connector={store.profile.connector}
              wallet={store.profile.address}
              n={5}
              what="tokens"
              onCancel={() => backFromBuyMore(0)}
              onConfirm={(got) => backFromBuyMore(Number(got) || 0)}
            />
            ) : null}
          </div>
        ) : null}

        {phase === "quickbuy" && offer ? (
          <div className="arc-modal arc-cont" data-testid="arc-quickbuy">
            <p className="kicker arc-cont-kick">Out of coins</p>
            <h2 className="arc-cont-title">1 tap to keep your run alive</h2>
            {pretend ? <p className="pretend-tag" data-testid="arc-qb-pretend">PREVIEW · pretend purchase · no money moves</p> : null}
            <p className="pay-price">
              <b>1 coin · {PLAY_USD_LABEL}</b>
              {buyQuote.quote ? ` · ${buyQuote.quote.amountDisplay} ${buyQuote.quote.symbol}` : ""}
            </p>
            <div className="seg pay-chains" role="tablist" aria-label="Pay with">
              {ENABLED_ASSETS.map((x) => (
                <button key={x.id} type="button" className={contAsset === x.id ? "on" : ""} data-testid={`arc-qb-asset-${x.id}`} onClick={() => setContAsset(x.id)}>
                  {x.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn arc-cont-btn"
              data-testid="arc-quickbuy-btn"
              disabled={contBusy || !buyQuote.token || buyQuote.left <= 0}
              onClick={() => void quickBuy()}
            >
              <img className="btn-coin" src="/coins/coin_gold.gif" alt="" />
              {contBusy ? "Buying…" : buyQuote.quote ? `Buy 1 coin & continue` : buyQuote.err || "Getting price…"}
            </button>
            {contNote ? <p className="warn" data-testid="arc-cont-note">{contNote}</p> : null}
            <p className="dim">Your wallet sends the exact amount to the treasury. The coin is yours even if the run ends first.</p>
            <button type="button" className="btn ghost arc-buymore" data-testid="arc-qb-buymore" disabled={contBusy} onClick={openBuyMore}>
              Buy more coins
            </button>
            <button type="button" className="btn ghost" disabled={contBusy} onClick={() => void endRun()}>
              End run
            </button>
          </div>
        ) : null}

        {phase === "paying" ? (
          <div className="arc-modal" data-testid="arc-pay">
            <p className="kicker">{store.profile.connector}</p>
            <h2>Pay {PLAY_USD_LABEL} to continue</h2>
            <p className="pay-price" data-testid="arc-pay-usd">
              <b>{PLAY_USD_LABEL} / continue</b>
              {contQuote.quote ? ` · ${contQuote.quote.amountDisplay} ${contQuote.quote.symbol}` : ""}
            </p>
            <div className="seg pay-chains" role="tablist" aria-label="Pay with">
              {ENABLED_ASSETS.map((x) => (
                <button key={x.id} type="button" className={contAsset === x.id ? "on" : ""} data-testid={`arc-pay-asset-${x.id}`} onClick={() => setContAsset(x.id)}>
                  {x.label}
                </button>
              ))}
              {SOON_ASSETS.map((x) => (
                <button key={x.id} type="button" disabled title="Coming soon" data-testid={`arc-pay-asset-${x.id}`}>
                  {x.label} <small>soon</small>
                </button>
              ))}
            </div>
            <p className="arc-how" data-testid="arc-pay-amount">
              {contQuote.quote
                ? `${contQuote.quote.amountDisplay} ${contQuote.quote.symbol} · locked ${mmss(contQuote.left)}`
                : contQuote.err || (contQuote.pending ? "Getting price…" : "Getting price…")}
            </p>
            <p className="warn pay-warn">Your wallet sends the exact amount. Approve it before the timer runs out.</p>
            <p className="warn pay-warn">Mint Passes go to the wallet that pays. Cash prizes go to the top 3 by most tickets on the Floor board, paid after the mint sells out.</p>
            {contNote ? <p className="warn" data-testid="arc-pay-note">{contNote}</p> : null}
            <button
              type="button"
              className="btn"
              data-testid="arc-pay-confirm"
              disabled={!!contQuote.quote && (!contQuote.token || contQuote.left <= 0)}
              onClick={() => { if (contQuote.quote && contQuote.token && contQuote.left > 0) void payContinue(); else void contQuote.refresh(true); }}
            >
              {payingRef.current ? "Confirming…" : contQuote.quote ? `Confirm ${contQuote.quote.amountDisplay} ${contQuote.quote.symbol}` : contQuote.err ? "Try again" : "Getting price…"}
            </button>
            <button type="button" className="btn ghost" onClick={() => void endRun()}>
              End run instead
            </button>
          </div>
        ) : null}

        {phase === "dying" || phase === "ending" ? (
          <div className="arc-modal small" data-testid="arc-wait">
            <p className="kicker">Server replay</p>
            <p className="arc-how">Re-simulating your run from the seed…</p>
          </div>
        ) : null}

        {phase === "error" ? (
          <div className="arc-modal" data-testid="arc-error">
            <p className="kicker">Signal unstable</p>
            <p className="arc-how">{error}</p>
            <button type="button" className="btn" onClick={again}>
              Try again
            </button>
          </div>
        ) : null}

        {ticketHype ? (
          <div className="arc-ticket-hype" key={ticketHype} data-testid="arc-ticket-hype" role="status" aria-live="polite">
            <div className="arc-th-rays" aria-hidden="true" />
            <div className="arc-th-stub" aria-hidden="true">🎟️</div>
            <strong className="arc-th-word">TICKET!</strong>
            <span className="arc-th-sub">+1 Mint Pass ticket</span>
          </div>
        ) : null}

        {phase === "results" && result && lucky && !passParty ? (
          <div className="arc-lucky-wrap" data-testid="arc-lucky">
            <div className="arc-modal arc-lucky" role="dialog" aria-modal="true" aria-labelledby="arc-lucky-text">
              <div className="arc-lucky-rays" aria-hidden="true" />
              <div className="arc-lucky-confetti" aria-hidden="true">
                {Array.from({ length: 14 }, (_, i) => (
                  <i key={i} style={{ ["--i" as string]: i } as React.CSSProperties} />
                ))}
              </div>
              <p className="kicker arc-lucky-kick">Lucky day</p>
              <div className="arc-lucky-stub" aria-hidden="true">🎟️</div>
              <p className="arc-lucky-text" id="arc-lucky-text" data-testid="arc-lucky-text">{LUCKY_TEXT}</p>
              <button type="button" className="btn arc-lucky-btn" data-testid="arc-lucky-btn" onClick={again}>
                Keep my streak
              </button>
            </div>
          </div>
        ) : null}

        {phase === "results" && result && passParty ? (
          <div className="arc-pass-wrap" data-testid="arc-pass-party">
            <div className="arc-pass-glow" aria-hidden="true" />
            <div className="arc-lucky-confetti arc-pass-confetti" aria-hidden="true">
              {Array.from({ length: 22 }, (_, i) => (
                <i key={i} style={{ ["--i" as string]: i } as React.CSSProperties} />
              ))}
            </div>
            <div className="arc-pass-fly" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <span key={i} style={{ ["--i" as string]: i } as React.CSSProperties}>🎟️</span>
              ))}
            </div>
            <div className="arc-pass-card" role="dialog" aria-modal="true" aria-labelledby="arc-pass-title">
              <p className="arc-pass-kick">5/5 tickets</p>
              <h2 className="arc-pass-title" id="arc-pass-title">MINT PASS UNLOCKED</h2>
              <p className="arc-pass-free" data-testid="arc-pass-free">MINT PASS = FREE MINT</p>
              {result.mintPassNo && result.mintPassNo > 0 && result.passShareId ? (
                <>
                  <p className="arc-pass-nudge" data-testid="arc-pass-no">{`MINT PASS GRANTED ${passTag(result.mintPassNo)}`}</p>
                  <img
                    className="arc-card"
                    src={`/api/card/${encodeURIComponent(result.passShareId)}.png`}
                    alt={`Mint Pass granted ${passTag(result.mintPassNo)}`}
                    data-testid="arc-pass-card"
                  />
                  <a
                    className="btn"
                    href={xIntentLink(mintPassShareText(result.mintPassNo), `${location.origin}/s/${encodeURIComponent(result.passShareId)}`)}
                    target="_blank"
                    rel="noreferrer"
                    data-testid="arc-pass-share-x"
                  >
                    Share to X
                  </a>
                </>
              ) : null}
              <p className="arc-pass-nudge">You're on fire. Your next pass starts now, so keep the streak going.</p>
              <button
                type="button"
                className="btn arc-lucky-btn"
                data-testid="arc-pass-btn"
                onClick={() => {
                  setPassParty(false);
                  if (!lucky) again();
                }}
              >
                Go for the next one
              </button>
            </div>
          </div>
        ) : null}

        {phase === "results" && result ? (
          <div className="arc-modal results" data-testid="arc-results">
            <p className="kicker" style={{ color: meta.color }}>{result.gameName}</p>
            <p className="arc-big" data-testid="arc-final">{result.score}</p>
            {result.newBest ? <p className="arc-best">NEW BEST</p> : null}
            <dl className="arc-stats">
              <div>
                <dt>{result.skillLabel}</dt>
                <dd>{result.skill}</dd>
              </div>
              <div>
                <dt>Continues</dt>
                <dd>{result.continues}</dd>
              </div>
              <div>
                <dt>Best combo</dt>
                <dd>{result.bestCombo}</dd>
              </div>
              <div>
                <dt>Mint Pass tickets</dt>
                <dd data-testid="arc-tickets">{result.tickets}</dd>
              </div>
            </dl>
            <p className="arc-how">
              {result.flagged ? "Inputs looked automated. This run earns no tickets." : result.tierLine}
            </p>
            <img className="arc-card" src={`/api/card/${encodeURIComponent(result.shareId)}.png`} alt={`${result.gameName} share card`} data-testid="arc-card" />
            <div className="arc-row">
              <a className="btn" href={xIntentLink(shareText, shareUrl)} target="_blank" rel="noreferrer" data-testid="arc-share-x">
                Share on X
              </a>
              <button type="button" className="btn ghost" onClick={() => void shareImage()}>
                Save card
              </button>
            </div>
            {shareNote ? <p className="arc-dim">{shareNote}</p> : null}
            <div className="arc-row">
              <button type="button" className="btn" data-testid="arc-again" onClick={again}>
                Play again
              </button>
              <button type="button" className="btn ghost" data-testid="arc-pick" onClick={() => store.setScreen("home")}>
                Change game
              </button>
            </div>
            {!frame.sides ? (
              <ol className="arc-board">
                {!rows.length ? <li className="arc-board-empty"><span>Be the first</span></li> : null}
                {rows.map((r, i) => (
                  <li key={r.name + i} className={r.name === "You" ? "me" : ""}>
                    <span>{r.name}</span>
                    <b>{r.v}</b>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
