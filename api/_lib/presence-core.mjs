/**
 * Walk-in multiplayer presence + voice-chat signaling (same instance = same room).
 *
 * Transport: short HTTP heartbeats to /api/arcade/presence (Vercel functions have no WebSockets). Each heartbeat writes
 * this player's pose into one Redis hash and reads everyone else's, atomically in one Lua script (1 Upstash command).
 * Instances: a player keeps their instance while their heartbeat stays fresh; a new / returning player is put in the
 * lowest-numbered instance that has fewer than MAX_PLAYERS_PER_INSTANCE live players, else a new instance opens.
 * Voice: WebRTC audio peer-to-peer between players in the same instance; offers / answers / ICE candidates are relayed
 * through per-player Redis lists (only fetched while the player has voice on).
 * Players who never signed in can walk the street too, so presence accepts guests (random client id, "Guest" name);
 * a signed play session upgrades the name to the linked X handle or a short wallet.
 */
import { kvCommand, kvConfig, keyNs } from "./run-store.mjs";
import { readSession, xBindingOf, shortWallet } from "./gate-core.mjs";

/** Max players in one instance (you + 47 others). Matches the bench crowd's top step (48) the walk-in renders. */
export const MAX_PLAYERS_PER_INSTANCE = 48;
/** A player missing for this long is dropped from the instance (heartbeats are ~1.2 s apart). */
export const STALE_MS = 15000;
const SIG_TTL_S = 60;
const SIG_MAX_PER_BOX = 64;
const SIG_MAX_SEND = 24;
const SIG_MAX_BYTES = 12000;

const playersKey = () => `${keyNs()}:mp:players`;
const sigKey = (id) => `${keyNs()}:mp:sig:${id}`;

const PRESENCE_LUA = `-- unknowns:mp presence v1
local key = KEYS[1]
local id = ARGV[1]
local now = tonumber(ARGV[2])
local stale = tonumber(ARGV[3])
local cap = tonumber(ARGV[4])
local leave = ARGV[6] == '1'
local all = redis.call('HGETALL', key)
local live = {}
for i = 1, #all, 2 do
  local pid = all[i]
  local ok, rec = pcall(cjson.decode, all[i + 1])
  if ok and type(rec) == 'table' and rec.t and (now - tonumber(rec.t)) <= stale then
    live[pid] = rec
  else
    redis.call('HDEL', key, pid)
  end
end
local inst = 0
if leave then
  redis.call('HDEL', key, id)
  live[id] = nil
else
  local rec = cjson.decode(ARGV[5])
  rec.t = now
  local mine = live[id]
  if mine and mine.i then
    rec.i = mine.i
  else
    local counts = {}
    local maxi = 1
    for _, p in pairs(live) do
      local pi = tonumber(p.i) or 1
      counts[pi] = (counts[pi] or 0) + 1
      if pi > maxi then maxi = pi end
    end
    local chosen = maxi + 1
    for k = 1, maxi do
      if (counts[k] or 0) < cap then chosen = k break end
    end
    rec.i = chosen
  end
  live[id] = rec
  redis.call('HSET', key, id, cjson.encode(rec))
  redis.call('EXPIRE', key, 300)
  inst = rec.i
end
local peers = {}
local count = 0
if inst > 0 then
  for pid, p in pairs(live) do
    if tonumber(p.i) == inst then
      count = count + 1
      if pid ~= id then
        table.insert(peers, { id = pid, x = p.x, z = p.z, yaw = p.yaw, a = p.a, n = p.n, v = p.v or 0 })
      end
    end
  end
end
return cjson.encode({ i = inst, c = count, p = peers })
`;

// ---- per-instance memory fallback (local dev / tests without KV) ----
const mem = { players: new Map(), sig: new Map() };
export function _resetPresenceMemory() { mem.players.clear(); mem.sig.clear(); }

function memPresence(id, now, state, leave) {
  for (const [pid, rec] of mem.players) if (now - rec.t > STALE_MS) mem.players.delete(pid);
  let inst = 0;
  if (leave) mem.players.delete(id);
  else {
    const rec = { ...state, t: now };
    const mine = mem.players.get(id);
    if (mine && mine.i) rec.i = mine.i;
    else {
      const counts = new Map();
      let maxi = 1;
      for (const p of mem.players.values()) {
        counts.set(p.i, (counts.get(p.i) || 0) + 1);
        if (p.i > maxi) maxi = p.i;
      }
      let chosen = maxi + 1;
      for (let k = 1; k <= maxi; k++) if ((counts.get(k) || 0) < MAX_PLAYERS_PER_INSTANCE) { chosen = k; break; }
      rec.i = chosen;
    }
    mem.players.set(id, rec);
    inst = rec.i;
  }
  const peers = [];
  let count = 0;
  if (inst > 0) for (const [pid, p] of mem.players) {
    if (p.i !== inst) continue;
    count++;
    if (pid !== id) peers.push({ id: pid, x: p.x, z: p.z, yaw: p.yaw, a: p.a, n: p.n, v: p.v || 0 });
  }
  return { i: inst, c: count, p: peers };
}

const ID_RE = /^[a-z0-9]{8,40}$/;
const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : 0; };
const r2 = (n) => Math.round(n * 100) / 100;

async function nameFor(headers, body, now) {
  const s = readSession(headers, body, now);
  if (!s) return "Guest";
  try {
    const b = await xBindingOf(s.wallet);
    const u = String(b?.username || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 15);
    if (u) return "@" + u;
  } catch { /* name is cosmetic */ }
  return shortWallet(s.wallet);
}

function cleanSignals(list, from) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const m of list.slice(0, SIG_MAX_SEND)) {
    const to = String(m?.to || "");
    const type = String(m?.type || "");
    if (!ID_RE.test(to) || to === from || !["offer", "answer", "ice", "bye"].includes(type)) continue;
    const data = m?.data ?? null;
    const text = JSON.stringify({ from, type, data });
    if (text.length > SIG_MAX_BYTES) continue;
    out.push({ to, text });
  }
  return out;
}

async function pushSignals(msgs) {
  if (!msgs.length) return;
  if (kvConfig()) {
    await Promise.all(msgs.map(async ({ to, text }) => {
      const k = sigKey(to);
      await kvCommand(["RPUSH", k, text]);
      await kvCommand(["LTRIM", k, String(-SIG_MAX_PER_BOX), "-1"]);
      await kvCommand(["EXPIRE", k, String(SIG_TTL_S)]);
    }));
    return;
  }
  for (const { to, text } of msgs) {
    const box = mem.sig.get(to) || [];
    box.push(text);
    while (box.length > SIG_MAX_PER_BOX) box.shift();
    mem.sig.set(to, box);
  }
}

async function pullSignals(id) {
  let raw = [];
  if (kvConfig()) {
    const k = sigKey(id);
    raw = (await kvCommand(["LRANGE", k, "0", "-1"])) || [];
    if (raw.length) await kvCommand(["DEL", k]);
  } else {
    raw = mem.sig.get(id) || [];
    mem.sig.delete(id);
  }
  return raw.map((t) => { try { return typeof t === "string" ? JSON.parse(t) : t; } catch { return null; } }).filter(Boolean);
}

/** POST /api/arcade/presence */
export async function presenceRoute(body = {}, headers = {}, now = Date.now()) {
  const id = String(body?.id || "");
  if (!ID_RE.test(id)) return { status: 400, body: { error: "Bad player id." }, noStore: true };
  const leave = body?.leave === true;
  const state = {
    x: r2(num(body?.x, -200, 200)),
    z: r2(num(body?.z, -200, 200)),
    yaw: r2(num(body?.yaw, -10, 10)),
    a: Math.max(0, Math.min(9999, Math.trunc(Number(body?.a) || 0))),
    n: leave ? "" : await nameFor(headers, body, now),
    v: body?.v ? 1 : 0,
  };
  let res;
  try {
    if (kvConfig()) {
      const out = await kvCommand(["EVAL", PRESENCE_LUA, "1", playersKey(), id, String(now), String(STALE_MS), String(MAX_PLAYERS_PER_INSTANCE), JSON.stringify(state), leave ? "1" : "0"]);
      res = JSON.parse(String(out));
    } else {
      res = memPresence(id, now, state, leave);
    }
    await pushSignals(cleanSignals(body?.sig, id));
    const sig = !leave && body?.vs ? await pullSignals(id) : [];
    const peers = Array.isArray(res.p) ? res.p : [];
    return {
      status: 200,
      noStore: true,
      body: { instance: Number(res.i) || 0, count: Number(res.c) || 0, cap: MAX_PLAYERS_PER_INSTANCE, peers, sig, voice: true },
    };
  } catch (e) {
    return { status: 503, noStore: true, body: { error: "Multiplayer is unavailable right now.", reason: "store" } };
  }
}
