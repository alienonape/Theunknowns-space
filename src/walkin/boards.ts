import { PLAY_IDS, type GameId } from "../game/engine.mjs";
import { ARCADE_META, loadBests } from "../arcadeMeta";
import { getSession } from "../gate";

/** Shared server board. An empty tab shows "Be the first". The signed-in row is highlighted as you. */
export const BE_FIRST = "BE THE FIRST";

export type BoardRowW = { rank: number; name: string; wallet: string; x: boolean; alien: boolean; score: number; you?: boolean };
export type Me = { name: string; wallet: string; x: boolean; alien: boolean } | null;

export const BOARD_TABS: { id: "floor" | GameId; name: string; color: string; unit: string }[] = [
  { id: "floor", name: "Floor", color: "#ff148c", unit: "tickets" },
  ...PLAY_IDS.map((id) => ({ id, name: ARCADE_META[id].name, color: ARCADE_META[id].color, unit: "pts" })),
];

/** Client/CDN/server all sit near 5s so a new score shows up for other players quickly. */
export const BOARD_TTL_MS = 5_000;
export const BOARD_POLL_MS = 5_000;
type Tabs = Record<string, BoardRowW[]>;
let snap: { at: number; tabs: Tabs } | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const fn of listeners) fn();
}

export function subscribeBoards(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function decorate(rows: BoardRowW[] | undefined, me: Me): BoardRowW[] {
  return (rows || []).map((r) => ({
    ...r,
    wallet: r.wallet || "",
    you: !!(me && r.name && (r.name === me.name || (!!me.wallet && r.name === me.wallet))),
  }));
}

export function gameBoard(id: GameId, me: Me): BoardRowW[] {
  return decorate(snap?.tabs[id], me);
}

/** Floor board: all-time server tickets across cabinets. */
export function floorBoard(me: Me, _myTickets?: number): BoardRowW[] {
  return decorate(snap?.tabs.floor, me);
}

export function boardReady(): boolean {
  return !!snap;
}

async function pull(): Promise<void> {
  try {
    const res = await fetch("/api/arcade/board", { cache: "no-store", headers: { Accept: "application/json" } });
    if (!res.ok) return;
    const data = await res.json();
    const tabs: Tabs = data?.tabs && typeof data.tabs === "object" ? data.tabs : {};
    if (data?.tab && Array.isArray(data.rows) && !data.tabs) tabs[data.tab] = data.rows;
    snap = { at: Date.now(), tabs };
    notify();
  } catch {
    /* keep last snapshot */
  }
}

/** Fetch (or reuse) the shared board. Safe to call often; 5s client cache matches the API/CDN cache. */
export function refreshBoards(force = false): Promise<void> {
  if (!force && snap && Date.now() - snap.at < BOARD_TTL_MS) return Promise.resolve();
  if (!force && inflight) return inflight;
  inflight = pull().finally(() => {
    inflight = null;
  });
  return inflight;
}

const LEGACY_FLAG = "unknowns.arcade.best.migrated.v1";

/** One-time signed-in upload of localStorage bests. Server caps, marks legacy, never prize-eligible. */
export async function migrateLocalBests(): Promise<boolean> {
  try {
    if (typeof localStorage === "undefined") return false;
    if (localStorage.getItem(LEGACY_FLAG)) return false;
    if (!getSession()) return false;
    const bests = loadBests();
    const payload: Record<string, number> = {};
    for (const id of PLAY_IDS) {
      const n = Math.floor(Number(bests[id]) || 0);
      if (n > 0) payload[id] = n;
    }
    if (!Object.keys(payload).length) return false;
    const res = await fetch("/api/arcade/legacy-board", {
      method: "POST",
      headers: { Accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ bests: payload }),
    });
    if (res.status === 200 || res.status === 409) {
      localStorage.setItem(LEGACY_FLAG, "1");
    }
    return res.ok;
  } catch {
    return false;
  }
}

function upsertTab(tabs: Tabs, tab: string, row: BoardRowW): BoardRowW[] {
  const rows = [...(tabs[tab] || [])];
  const i = rows.findIndex((r) => r.name === row.name);
  if (i >= 0) {
    if (row.score <= rows[i].score) return rows;
    rows[i] = { ...rows[i], ...row, score: row.score };
  } else {
    rows.push(row);
  }
  rows.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return rows.map((r, idx) => ({ ...r, rank: idx + 1 }));
}

/**
 * Instantly show a just-submitted, published score on this client (write-on-new-best).
 * Flagged and prize-review holds stay off the public board. A fetch then reconciles names.
 */
export function applySubmittedScore(r: {
  game: string;
  score: number;
  flagged?: boolean;
  pendingReview?: boolean;
  name: string;
  x?: boolean;
  alien?: boolean;
}): void {
  if (r.flagged) return;
  const score = Math.floor(Number(r.score) || 0);
  const name = String(r.name || "").trim();
  if (!(score > 0) || !name || /0x[0-9a-fA-F]{40}/.test(name)) return;
  const tabs: Tabs = { ...(snap?.tabs || {}) };
  const row: BoardRowW = { rank: 0, name, wallet: "", x: !!r.x, alien: !!r.alien, score };
  tabs[r.game] = upsertTab(tabs, r.game, row);
  snap = { at: Date.now(), tabs };
  notify();
}

let watchers = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;

function pollIfVisible() {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  void refreshBoards(true);
}

/** While the arcade/board is on screen, refresh every 5s. Paused when the tab is hidden (no extra Upstash). */
export function startBoardWatch(): () => void {
  watchers += 1;
  if (watchers === 1 && typeof document !== "undefined") {
    pollIfVisible();
    pollTimer = setInterval(pollIfVisible, BOARD_POLL_MS);
    document.addEventListener("visibilitychange", pollIfVisible);
  }
  return () => {
    watchers -= 1;
    if (watchers <= 0) {
      watchers = 0;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", pollIfVisible);
    }
  };
}


/** Latest server-granted Mint Pass share card for the signed-in wallet. Real pass numbers only. */
export async function fetchPassShare(): Promise<{ passNo: number; passShareId: string } | null> {
  try {
    const res = await fetch("/api/arcade/pass-share", { method: "POST", headers: { "content-type": "application/json" }, body: "{}", cache: "no-store" });
    if (!res.ok) return null;
    const data = (await res.json()) as { passNo?: number; passShareId?: string };
    if (!data?.passShareId || !(Number(data.passNo) > 0)) return null;
    return { passNo: Math.floor(Number(data.passNo)), passShareId: data.passShareId };
  } catch {
    return null;
  }
}
