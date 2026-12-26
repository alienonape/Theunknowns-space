#!/usr/bin/env node
/**
 * Owner CLI for the claim system. Calls the same server-side admin API as /admin, authenticated with ADMIN_API_KEY
 * (x-admin-key). Every action lands in the audit log as actor "assistant-cli".
 * Config: .admin.env next to package.json (chmod 600, never committed): ADMIN_API_KEY, ADMIN_BASE_URL, ADMIN_SHARE_URL
 * (a ?_vercel_share link for a protected preview; optional). Flags override: --url, --share.
 *
 *   node scripts/admin.mjs stats
 *   node scripts/admin.mjs add-list --name xyz --label "XYZ collab" --file list.csv --per-address 5 --cap 250 [--off]
 *   node scripts/admin.mjs topup --address 0x… --credits 3 --reason "giveaway"
 *   node scripts/admin.mjs toggle --name xyz --on|--off
 *   node scripts/admin.mjs audit [--limit 20]
 *   node scripts/admin.mjs snapshot [--file snap.json]   (no --file = status)
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = resolve(root, ".admin.env");
const env = {};
if (existsSync(envFile))
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }

const [cmd, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i += 1) {
  const a = rest[i];
  if (!a.startsWith("--")) continue;
  const k = a.slice(2);
  const next = rest[i + 1];
  if (next === undefined || next.startsWith("--")) args[k] = true;
  else {
    args[k] = next;
    i += 1;
  }
}

const KEY = process.env.ADMIN_API_KEY || env.ADMIN_API_KEY;
const BASE = String(args.url || process.env.ADMIN_BASE_URL || env.ADMIN_BASE_URL || "").replace(/\/$/, "");
const SHARE = args.share || process.env.ADMIN_SHARE_URL || env.ADMIN_SHARE_URL || "";
if (!KEY) die(`No ADMIN_API_KEY (looked in ${envFile}).`);
if (!BASE) die("No ADMIN_BASE_URL (set it in .admin.env or pass --url).");

function die(m) {
  console.error(m);
  process.exit(1);
}

let cookie = "";
async function shareCookie() {
  if (!SHARE || cookie) return;
  const r = await fetch(SHARE, { redirect: "manual" });
  const set = r.headers.getSetCookie?.() || [];
  cookie = set.map((c) => c.split(";")[0]).join("; ");
}

async function call(path, body) {
  await shareCookie();
  const res = await fetch(`${BASE}/api/admin/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", "x-admin-key": KEY, ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    die(`HTTP ${res.status} (not JSON; protected preview? set ADMIN_SHARE_URL): ${text.slice(0, 120)}`);
  }
  if (res.status !== 200) die(`HTTP ${res.status}: ${data.error || text}`);
  return data;
}

const out = (x) => console.log(JSON.stringify(x, null, 2));
switch (cmd) {
  case "passno-backfill": // dry run by default; --apply writes (idempotent)
    out(args.apply ? await call("passno-backfill", { apply: true }) : await call("passno-backfill"));
    break;
  case "stats": {
    const { lists } = await call("lists");
    for (const l of lists)
      console.log(`${l.name.padEnd(20)} ${l.enabled ? "on " : "off"} addr ${String(l.addresses).padStart(5)}  total ${String(l.total ?? "-").padStart(5)}  cap ${String(l.cap ?? "-").padStart(5)}  claimed ${l.claimedCredits} cr / ${l.claimedAddresses} addr  remaining ${l.remaining ?? "-"}${l.kind === "holders" && !l.ready ? "  (snapshot coming soon)" : ""}`);
    break;
  }
  case "add-list": {
    if (!args.name || !args.file) die("add-list needs --name and --file");
    out(await call("list", { name: args.name, label: args.label || args.name, csv: readFileSync(resolve(String(args.file)), "utf8"), perAddress: Number(args["per-address"]) || 0, cap: Number(args.cap) || 0, enabled: !args.off }));
    break;
  }
  case "topup":
    if (!args.address || !args.credits || !args.reason) die("topup needs --address --credits --reason");
    out(await call("topup", { address: args.address, credits: Number(args.credits), reason: String(args.reason) }));
    break;
  case "toggle":
    if (!args.name || (!args.on && !args.off)) die("toggle needs --name and --on or --off");
    out(await call("toggle", { name: args.name, enabled: !!args.on }));
    break;
  case "audit": {
    const { entries } = await call(`audit?limit=${Number(args.limit) || 20}`);
    for (const e of entries) console.log(`${new Date(e.at).toLocaleString("en-US", { timeZone: "America/Los_Angeles" })} PT  ${e.actor.padEnd(14)} ${e.action.padEnd(16)} ${JSON.stringify(e.detail)}`);
    break;
  }
  case "snapshot":
    out(args.file ? await call("snapshot", { snapshot: readFileSync(resolve(String(args.file)), "utf8") }) : await call("snapshot"));
    break;
  case "whoami":
    out(await call("me"));
    break;
  case "xbinds":
    out(await call("xbinds"));
    break;
  case "xrelease":
    // owner-approved: clear one X account's link (both directions) so it can be connected fresh
    if (!args.username && !args.xid && !args.wallet) die("xrelease --username <handle> | --xid <id> | --wallet <addr>");
    out(await call("xrelease", { username: args.username ? String(args.username) : "", xid: args.xid ? String(args.xid) : "", wallet: args.wallet ? String(args.wallet) : "" }));
    break;
  default:
    die("commands: stats | add-list | topup | toggle | audit | snapshot | whoami | xbinds | xrelease (--username|--xid|--wallet)");
}
