import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { HOLDER_ADDRESS, VISITOR_ADDRESS, alienTokenIds, utcDay } from "./model";

export type Screen = "home" | "gate" | "game" | "results" | "board" | "pass" | "fair";
export type Connector = "Glyph" | "WalletConnect";

export type Profile = {
  connected: boolean;
  holder: boolean;
  aliens: number;
  connector: Connector;
  address: string;
  /** Real Alien on Ape token ids read from ApeChain (live check). Empty = preview ids. */
  tokenIds?: number[];
  /** How the holder was verified: preview mock, direct owner, or delegate.xyz vault. */
  source?: "preview" | "owner" | "delegate";
  vaults?: string[];
};

export type RunResult = {
  rounds: number;
  score: number;
  timing: number;
  baseTickets: number;
  holderRate: number;
  holderBonus: number;
  shareBonus: number;
  awarded: number;
  capped: boolean;
  outcome: "win" | "lose" | "unstable";
  flagged: boolean;
  bestStreak: number;
  phase: string;
  shareId: string;
  rank: number;
  nearMiss: boolean;
  wallet: string;
  aliens: number;
  holder: boolean;
  date: string;
  runId: string;
  tickets: number;
  signals: number;
  nextGap: number;
  signalsGap: number;
  tierLine: string;
  nextTier: number | null;
  topTier: boolean;
  newBest: boolean;
  previousBest: number;
  continues?: number;
  perfects?: number;
  missionBonus?: number;
};

export function levelFor(xp: number): number {
  return Math.min(6, 1 + Math.floor(Math.max(0, xp) / 400));
}

export const SKINS = ["Signal", "Trail", "Halo", "Core", "Drift", "Surge"];

type Save = {
  v: 3;
  day: string;
  profile: Profile;
  sound: boolean;
  motion: boolean;
  ticketsToday: number;
  usedAliens: number[];
  paidCount: number;
  shared: boolean;
  best: number;
  last: RunResult | null;
  xp: number;
  playStreak: number;
  lastPlay: string;
  playedDays: string[];
};

const KEY = "unknowns.preview.v2";

const EMPTY_PROFILE: Profile = {
  connected: false,
  holder: true,
  aliens: 3,
  connector: "Glyph",
  address: HOLDER_ADDRESS,
};

function prefersMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function blank(day: string): Save {
  return {
    v: 3,
    day,
    profile: EMPTY_PROFILE,
    sound: true,
    motion: prefersMotion(),
    ticketsToday: 0,
    usedAliens: [],
    paidCount: 0,
    shared: false,
    best: 0,
    last: null,
    xp: 0,
    playStreak: 0,
    lastPlay: "",
    playedDays: [],
  };
}

function load(): Save {
  const today = utcDay();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return blank(today);
    const data = JSON.parse(raw) as {
      v?: number;
      day?: string;
      profile?: Profile;
      sound?: boolean;
      motion?: boolean;
      ticketsToday?: number;
      usedAliens?: number[];
      paidCount?: number;
      shared?: boolean;
      best?: number;
      last?: RunResult | null;
      xp?: number;
      playStreak?: number;
      lastPlay?: string;
      playedDays?: string[];
    };
    if (!data || (data.v !== 2 && data.v !== 3) || !data.profile) return blank(today);
    const usedAliens = Array.isArray(data.usedAliens) ? data.usedAliens : [];
    const next: Save = {
      ...blank(today),
      ...data,
      v: 3,
      profile: data.profile,
      day: data.day || today,
      usedAliens,
      motion: typeof data.motion === "boolean" ? data.motion : prefersMotion(),
      xp: Number(data.xp) || 0,
      playStreak: Number(data.playStreak) || 0,
      lastPlay: data.lastPlay || "",
      playedDays: Array.isArray(data.playedDays) ? data.playedDays : [],
    };
    if (data.day !== today) {
      return { ...next, day: today, ticketsToday: 0, paidCount: 0, shared: false };
    }
    return next;
  } catch {
    return blank(today);
  }
}

type Store = {
  game: string;
  setGame: (game: string) => void;
  screen: Screen;
  setScreen: (screen: Screen) => void;
  walletOpen: boolean;
  setWalletOpen: (open: boolean) => void;
  profile: Profile;
  connect: (holder: boolean, aliens: number, connector: Connector) => void;
  setProfile: (p: Profile) => void;
  disconnect: () => void;
  sound: boolean;
  toggleSound: () => void;
  motion: boolean;
  toggleMotion: () => void;
  xp: number;
  level: number;
  playStreak: number;
  playedDays: string[];
  ticketsToday: number;
  usedAliens: number[];
  alienIds: number[];
  paidCount: number;
  freeLeft: number;
  shared: boolean;
  best: number;
  last: RunResult | null;
  humanOk: boolean;
  verifyHuman: () => void;
  beginRun: (kind: "free" | "paid", alienTokenId?: number) => void;
  finishRun: (input: Omit<RunResult, "holderRate" | "shareBonus">, goToResults?: boolean) => void;
  share: () => number;
  resetPreview: () => void;
};

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const value = useContext(Ctx);
  if (!value) throw new Error("Store missing");
  return value;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const saved = useRef<Save | null>(null);
  if (!saved.current) saved.current = load();
  const seed = saved.current;

  const [screen, setScreenState] = useState<Screen>("home");
  const [game, setGameState] = useState<string>(() => {
    try {
      const g = localStorage.getItem("unknowns.arcade.game") || "stack";
      return ["stack", "pilot", "orbit", "beam", "flip"].includes(g) ? g : "stack";
    } catch {
      return "stack";
    }
  });
  const [walletOpen, setWalletOpen] = useState(false);
  const [profile, setProfile] = useState<Profile>(seed.profile);
  const [sound, setSound] = useState(seed.sound);
  const [motion, setMotion] = useState(seed.motion);
  const [xp, setXp] = useState(seed.xp);
  const [playStreak, setPlayStreak] = useState(seed.playStreak);
  const [lastPlay, setLastPlay] = useState(seed.lastPlay);
  const [playedDays, setPlayedDays] = useState<string[]>(seed.playedDays);
  const [ticketsToday, setTicketsToday] = useState(seed.ticketsToday);
  const [usedAliens, setUsedAliens] = useState<number[]>(seed.usedAliens);
  const [paidCount, setPaidCount] = useState(seed.paidCount);
  const [shared, setShared] = useState(seed.shared);
  const [best, setBest] = useState(seed.best);
  const [last, setLast] = useState<RunResult | null>(seed.last);
  const [humanOk, setHumanOk] = useState(false);
  const day = seed.day;
  const lock = useRef(false);
  const shareLock = useRef(seed.shared);

  useEffect(() => {
    const next: Save = {
      v: 3,
      day,
      profile,
      sound,
      motion,
      ticketsToday,
      usedAliens,
      paidCount,
      shared,
      best,
      last,
      xp,
      playStreak,
      lastPlay,
      playedDays,
    };
    localStorage.setItem(KEY, JSON.stringify(next));
  }, [profile, sound, motion, ticketsToday, usedAliens, paidCount, shared, best, last, day, xp, playStreak, lastPlay, playedDays]);

  useEffect(() => {
    document.documentElement.classList.toggle("motion-off", !motion);
    document.documentElement.classList.toggle("motion-on", motion);
  }, [motion]);

  const alienIds = profile.connected && profile.holder ? (profile.tokenIds && profile.tokenIds.length ? profile.tokenIds : alienTokenIds(profile.aliens)) : [];
  const freeLeft = alienIds.filter((id) => !usedAliens.includes(id)).length;

  const api = useMemo<Store>(() => {
    return {
      game,
      setGame: (next) => {
        setGameState(next);
        try {
          localStorage.setItem("unknowns.arcade.game", next);
        } catch {
          /* private mode */
        }
      },
      screen,
      setScreen: (next) => {
        setScreenState(next);
        if (next === "gate") setHumanOk(false);
      },
      walletOpen,
      setWalletOpen,
      profile,
      connect: (holder, aliens, connector) => {
        const count = Math.max(1, Math.min(3333, Math.floor(aliens) || 1));
        setProfile({
          connected: true,
          holder,
          aliens: count,
          connector,
          address: holder ? HOLDER_ADDRESS : VISITOR_ADDRESS,
          source: "preview",
        });
        setWalletOpen(false);
      },
      setProfile: (p) => setProfile(p),
      disconnect: () => {
        setProfile((current) => ({ ...current, connected: false }));
        setWalletOpen(false);
      },
      sound,
      toggleSound: () => setSound((value) => !value),
      motion,
      toggleMotion: () => setMotion((value) => !value),
      xp,
      level: levelFor(xp),
      playStreak,
      playedDays,
      ticketsToday,
      usedAliens,
      alienIds,
      paidCount,
      freeLeft,
      shared,
      best,
      last,
      humanOk,
      verifyHuman: () => setHumanOk(true),
      beginRun: (kind, alienTokenId) => {
        lock.current = false;
        if (kind === "free" && alienTokenId) {
          setUsedAliens((ids) => (ids.includes(alienTokenId) ? ids : [...ids, alienTokenId]));
        }
        if (kind === "paid") setPaidCount((value) => value + 1);
        setScreenState("game");
      },
      finishRun: (input, goToResults = true) => {
        if (lock.current) return;
        lock.current = true;
        const result: RunResult = {
          ...input,
          shareBonus: 0,
          holderRate: 0, // holder ticket bonus removed
          awarded: input.flagged ? 0 : input.awarded,
          tickets: input.flagged ? 0 : input.tickets,
        };
        setLast(result);
        if (!result.flagged) {
          setTicketsToday((value) => value + result.awarded);
          setXp((value) => value + result.score);
          const today = utcDay();
          setPlayStreak((value) => {
            if (lastPlay === today) return Math.max(1, value);
            const previous = new Date(`${today}T00:00:00Z`);
            previous.setUTCDate(previous.getUTCDate() - 1);
            const yday = previous.toISOString().slice(0, 10);
            return lastPlay === yday ? value + 1 : 1;
          });
          setLastPlay(today);
          setPlayedDays((days) => (days.includes(today) ? days : [...days, today].slice(-14)));
        }
        setBest((value) => Math.max(value, result.score));
        if (goToResults) setScreenState("results");
        else lock.current = false;
      },
      share: () => {
        if (shared || shareLock.current || last?.flagged) return 0;
        shareLock.current = true;
        setShared(true);
        setTicketsToday((value) => value + 1);
        setLast((current) =>
          current ? { ...current, shareBonus: 1, awarded: current.awarded + 1 } : current,
        );
        return 1;
      },
      resetPreview: () => {
        shareLock.current = false;
        setTicketsToday(0);
        setUsedAliens([]);
        setPaidCount(0);
        setShared(false);
        setBest(0);
        setLast(null);
        setHumanOk(false);
        setXp(0);
        setPlayStreak(0);
        setLastPlay("");
        setPlayedDays([]);
        lock.current = false;
      },
    };
  }, [
    game,
    screen,
    walletOpen,
    profile,
    sound,
    motion,
    xp,
    playStreak,
    playedDays,
    lastPlay,
    ticketsToday,
    usedAliens,
    alienIds,
    paidCount,
    freeLeft,
    shared,
    best,
    last,
    humanOk,
  ]);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}
