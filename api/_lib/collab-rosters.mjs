/**
 * Wallets & Collabs roster: named lists of wallets with source tags, plus commitments and a
 * shared 333-spot pool. Tracking only — never grants credits, passes, or allowlist access.
 * Stored under the admin prefix at rosters/ (never lists/, grants/, or ledger/).
 */
import { randomBytes } from "node:crypto";
import { keccak_256 } from "@noble/hashes/sha3";
import { delKey, getJSON, putJSON } from "./admin-store.mjs";

async function audit(actor, action, detail) {
  const { audit: log } = await import("./admin-core.mjs");
  await log(actor, action, detail);
}

export const DEFAULT_POOL = 333;
export const MAX_ROSTER_ENTRIES = 20000;
export const MAX_COMMITMENTS = 2000;
export const COMMITMENT_KINDS = ["project", "founder", "person"];
const NAME_MAX = 80;
const NOTE_MAX = 500;
const LIST_NAME_MAX = 80;
const META = "rosters/meta.json";
const COMMITMENTS = "rosters/commitments.json";
const INDEX = "rosters/index.json";
const dataKey = (id) => `rosters/data/${id}.json`;

const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
const now = () => Date.now();
const newId = () => randomBytes(6).toString("hex");
const clip = (s, n) => String(s ?? "").trim().slice(0, n);
const nameKey = (s) => clip(s, NAME_MAX).toLowerCase();

export function isAddr(a) {
  return /^0x[0-9a-fA-F]{40}$/i.test(String(a || ""));
}

/** EIP-55: all-lower / all-upper is accepted; mixed case must match the checksum. Stored lowercase. */
export function normalizeAddress(input) {
  const raw = String(input || "").trim();
  if (!isAddr(raw)) return { ok: false, error: "Enter a valid 0x address (40 hex characters)." };
  const body = raw.slice(2);
  const lower = body.toLowerCase();
  const upper = body.toUpperCase();
  if (body !== lower && body !== upper) {
    const hash = Buffer.from(keccak_256(lower)).toString("hex");
    for (let i = 0; i < 40; i += 1) {
      const c = body[i];
      if (/[a-fA-F]/.test(c)) {
        const wantUpper = parseInt(hash[i], 16) >= 8;
        if (wantUpper !== (c === c.toUpperCase())) {
          return { ok: false, error: "Address checksum does not match." };
        }
      }
    }
  }
  return { ok: true, address: ("0x" + lower) };
}

export function parsePromised(v, { required = false } = {}) {
  if (v === undefined || v === null || v === "") {
    if (required) return { ok: false, error: "Promised must be a whole number of 0 or more." };
    return { ok: true, promised: 0, empty: true };
  }
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 1_000_000) {
    return { ok: false, error: "Promised must be a whole number of 0 or more." };
  }
  return { ok: true, promised: n, empty: false };
}

export function parseCsvText(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const lines = [];
  let i = 0;
  let cur = "";
  let field = "";
  let row = [];
  let q = false;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => {
    if (row.some((c) => String(c).trim())) lines.push(row);
    row = [];
  };
  while (i < src.length) {
    const ch = src[i];
    if (q) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; }
        else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") pushField();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      pushField();
      pushRow();
    } else field += ch;
    i += 1;
  }
  if (q) return { ok: false, error: "CSV has an unclosed quote." };
  if (field.length || row.length) { pushField(); pushRow(); }

  if (!lines.length) return { ok: true, headers: [], rows: [] };
  const normHead = (h) => String(h || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  const aliases = {
    wallet: ["wallet", "address", "addr", "wallets"],
    person: ["person", "people", "name"],
    founder: ["founder", "founders"],
    project: ["project", "projects", "collab"],
    note: ["note", "notes", "comment", "comments"],
    promised: ["promised", "promise", "spots", "mintspromised"],
  };
  const rawHeads = lines[0].map(normHead);
  const known = new Set(Object.values(aliases).flat());
  const col = {};
  for (const [fieldName, names] of Object.entries(aliases)) {
    const idx = rawHeads.findIndex((h) => names.includes(h));
    if (idx >= 0) col[fieldName] = idx;
  }
  const looksLikeHeader = rawHeads.some((h) => known.has(h));
  const hasHeader = col.wallet !== undefined || looksLikeHeader;
  const start = hasHeader ? 1 : 0;
  if (hasHeader && col.wallet === undefined) {
    return { ok: false, error: "CSV needs a wallet (or address) column." };
  }
  if (!hasHeader) col.wallet = 0; // first column is the wallet when there is no header

  const rows = [];
  for (let r = start; r < lines.length; r += 1) {
    const cells = lines[r];
    const get = (k) => (col[k] === undefined ? "" : String(cells[col[k]] ?? "").trim());
    rows.push({
      line: r + 1,
      wallet: get("wallet"),
      person: get("person"),
      founder: get("founder"),
      project: get("project"),
      note: get("note"),
      promised: get("promised"),
    });
  }
  return { ok: true, headers: hasHeader ? rawHeads : [], rows };
}

export function previewCsvRows(rawRows, existingEntries = []) {
  const byWallet = new Map(existingEntries.map((e) => [e.wallet, e]));
  const seen = new Map();
  const out = [];
  for (const raw of rawRows) {
    const addr = normalizeAddress(raw.wallet);
    const promised = parsePromised(raw.promised);
    if (!addr.ok) {
      out.push({ ...tagFields(raw), line: raw.line, wallet: String(raw.wallet || "").trim(), status: "invalid", error: addr.error });
      continue;
    }
    if (!promised.ok) {
      out.push({ ...tagFields(raw), line: raw.line, wallet: addr.address, status: "invalid", error: promised.error });
      continue;
    }
    const entry = { ...tagFields(raw), line: raw.line, wallet: addr.address, promised: promised.promised, status: "ok" };
    const prevInFile = seen.get(addr.address);
    const prevInList = byWallet.get(addr.address);
    if (prevInFile || prevInList) {
      entry.status = "duplicate";
      entry.existing = prevInList ? tagFields(prevInList) : tagFields(prevInFile);
      if (prevInList) entry.existingInList = true;
    }
    seen.set(addr.address, entry);
    out.push(entry);
  }
  return out;
}

function tagFields(e) {
  return {
    person: clip(e.person, NAME_MAX),
    founder: clip(e.founder, NAME_MAX),
    project: clip(e.project, NAME_MAX),
    note: clip(e.note, NOTE_MAX),
    promised: Number(e.promised) > 0 ? Math.floor(Number(e.promised)) : 0,
  };
}

async function loadMeta() {
  const m = (await getJSON(META)) || {};
  const pool = Number.isInteger(m.pool) && m.pool >= 0 ? m.pool : DEFAULT_POOL;
  return { pool, updatedAt: m.updatedAt || null, updatedBy: m.updatedBy || null };
}

async function loadCommitments() {
  const c = (await getJSON(COMMITMENTS)) || {};
  return Array.isArray(c.items) ? c.items : [];
}

async function loadIndex() {
  const i = (await getJSON(INDEX)) || {};
  return Array.isArray(i.lists) ? i.lists : [];
}

async function loadList(id) {
  if (!id || !/^[a-f0-9]{12}$/.test(id)) return null;
  return await getJSON(dataKey(id));
}

async function saveIndex(lists) {
  await putJSON(INDEX, { lists, updatedAt: now() });
}

async function saveCommitments(items) {
  await putJSON(COMMITMENTS, { items, updatedAt: now() });
}

function summarize(pool, commitments, lists) {
  const byKind = { project: 0, founder: 0, person: 0 };
  for (const c of commitments) if (byKind[c.kind] !== undefined) byKind[c.kind] += c.promised;
  // Pool "promised so far" uses project commitments (spot allocations). Founder/person
  // figures can overlap the same spots, so they are tracked separately and not summed in.
  const promised = byKind.project;
  const wallets = new Set();
  const filledBy = { project: new Map(), founder: new Map(), person: new Map() };
  let entryCount = 0;
  for (const list of lists) {
    for (const e of list.entries || []) {
      entryCount += 1;
      if (e.wallet) wallets.add(e.wallet);
      for (const kind of COMMITMENT_KINDS) {
        const k = nameKey(e[kind]);
        if (!k) continue;
        const m = filledBy[kind];
        if (!m.has(k)) m.set(k, new Set());
        m.get(k).add(e.wallet);
      }
    }
  }
  const filled = wallets.size;
  const remaining = pool - promised;
  const unfilled = promised - filled;
  const commitmentRows = commitments.map((c) => {
    const submitted = filledBy[c.kind]?.get(nameKey(c.name))?.size || 0;
    return { ...c, submitted, remaining: c.promised - submitted, over: submitted > c.promised };
  });
  return {
    pool,
    promised,
    promisedByKind: byKind,
    filled,
    entries: entryCount,
    remaining,
    unfilled,
    overPool: promised > pool,
    commitments: commitmentRows,
  };
}

async function snapshot() {
  const [meta, commitments, index] = await Promise.all([loadMeta(), loadCommitments(), loadIndex()]);
  const lists = [];
  for (const info of index) {
    const full = await loadList(info.id);
    lists.push(full || { ...info, entries: [] });
  }
  const summary = summarize(meta.pool, commitments, lists);
  return {
    pool: { total: meta.pool, updatedAt: meta.updatedAt, updatedBy: meta.updatedBy },
    lists: lists.map((l) => ({
      id: l.id,
      name: l.name,
      createdAt: l.createdAt,
      createdBy: l.createdBy,
      updatedAt: l.updatedAt,
      updatedBy: l.updatedBy,
      entries: l.entries || [],
      count: (l.entries || []).length,
    })),
    summary,
  };
}

function projectCounts(entries) {
  const m = new Map();
  for (const e of entries) {
    const k = e.project ? e.project : "(untagged)";
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].map(([project, count]) => ({ project, count })).sort((a, b) => b.count - a.count || a.project.localeCompare(b.project));
}

export function csvEscape(v) {
  let s = String(v ?? "");
  // spreadsheet formula injection: a cell starting with = + - @ (or tab / CR) is prefixed with ' so Excel / Sheets show it as text
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r\t']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function entriesToCsv(entries) {
  const head = ["wallet", "person", "founder", "project", "note", "promised"];
  const lines = [head.join(",")];
  for (const e of entries) {
    lines.push([e.wallet, e.person, e.founder, e.project, e.note, e.promised ?? 0].map(csvEscape).join(","));
  }
  return lines.join("\n") + "\n";
}

export function commitmentsToCsv(rows) {
  const head = ["kind", "name", "promised", "submitted", "remaining", "note"];
  const lines = [head.join(",")];
  for (const c of rows) {
    lines.push([c.kind, c.name, c.promised, c.submitted ?? "", c.remaining ?? "", c.note || ""].map(csvEscape).join(","));
  }
  return lines.join("\n") + "\n";
}

export function poolSummaryToCsv(summary, pool) {
  const lines = [
    "metric,value",
    `pool,${pool}`,
    `promised,${summary.promised}`,
    `promised_projects,${summary.promisedByKind.project}`,
    `promised_founders,${summary.promisedByKind.founder}`,
    `promised_persons,${summary.promisedByKind.person}`,
    `filled,${summary.filled}`,
    `entries,${summary.entries}`,
    `remaining,${summary.remaining}`,
    `unfilled,${summary.unfilled}`,
  ];
  return lines.join("\n") + "\n";
}

function overPoolBody(pool, promised, nextPromised) {
  return {
    overPool: true,
    pool,
    promised,
    nextPromised,
    error: `This would push project promised to ${nextPromised}, over the pool of ${pool}. Confirm to override.`,
  };
}

export async function collabDispatch({ method, body = {}, query, actor }) {
  if (!actor) return bad(403, "Admin only. Sign in with an admin wallet.");
  const op = String(body?.op || query?.get?.("op") || (method === "GET" ? "snapshot" : "")).trim();

  if (method === "GET" && (op === "snapshot" || op === "")) {
    const snap = await snapshot();
    return { status: 200, body: snap };
  }

  if (method === "POST" && op === "set-pool") {
    const n = Math.floor(Number(body.total));
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) return bad(400, "Pool must be a whole number of 0 or more.");
    const snap = await snapshot();
    if (snap.summary.promised > n && !body.override) {
      return { status: 409, body: overPoolBody(n, snap.summary.promised, snap.summary.promised) };
    }
    await putJSON(META, { pool: n, updatedAt: now(), updatedBy: actor });
    await audit(actor, "collab-pool", { pool: n, override: !!body.override });
    return { status: 200, body: await snapshot() };
  }

  if (method === "POST" && op === "create-list") {
    const name = clip(body.name, LIST_NAME_MAX);
    if (!name) return bad(400, "Give the list a name.");
    const index = await loadIndex();
    if (index.some((l) => nameKey(l.name) === nameKey(name))) return bad(409, "A list with that name already exists.");
    const id = newId();
    const at = now();
    const list = { id, name, entries: [], createdAt: at, createdBy: actor, updatedAt: at, updatedBy: actor };
    index.push({ id, name, createdAt: at, createdBy: actor, updatedAt: at, updatedBy: actor });
    await putJSON(dataKey(id), list);
    await saveIndex(index);
    await audit(actor, "collab-list-create", { id, name });
    const snap = await snapshot();
    return { status: 200, body: { ...snap, listId: id } };
  }

  if (method === "POST" && op === "rename-list") {
    const list = await loadList(body.id);
    if (!list) return bad(404, "No such list.");
    const name = clip(body.name, LIST_NAME_MAX);
    if (!name) return bad(400, "Give the list a name.");
    const index = await loadIndex();
    if (index.some((l) => l.id !== list.id && nameKey(l.name) === nameKey(name))) return bad(409, "A list with that name already exists.");
    list.name = name;
    list.updatedAt = now();
    list.updatedBy = actor;
    await putJSON(dataKey(list.id), list);
    await saveIndex(index.map((l) => (l.id === list.id ? { ...l, name, updatedAt: list.updatedAt, updatedBy: actor } : l)));
    await audit(actor, "collab-list-rename", { id: list.id, name });
    return { status: 200, body: await snapshot() };
  }

  if (method === "POST" && op === "delete-list") {
    if (!body.confirm) return bad(400, "Confirm deleting this list.");
    const list = await loadList(body.id);
    if (!list) return bad(404, "No such list.");
    const index = (await loadIndex()).filter((l) => l.id !== list.id);
    await delKey(dataKey(list.id));
    await saveIndex(index);
    await audit(actor, "collab-list-delete", { id: list.id, name: list.name, entries: (list.entries || []).length });
    return { status: 200, body: await snapshot() };
  }

  if (method === "POST" && op === "add-entry") {
    const list = await loadList(body.id);
    if (!list) return bad(404, "No such list.");
    const addr = normalizeAddress(body.wallet);
    if (!addr.ok) return bad(400, addr.error);
    const promised = parsePromised(body.promised);
    if (!promised.ok) return bad(400, promised.error);
    const existing = (list.entries || []).find((e) => e.wallet === addr.address);
    if (existing) {
      return {
        status: 409,
        body: {
          error: "That wallet is already on this list.",
          duplicate: true,
          existing: { wallet: existing.wallet, ...tagFields(existing) },
        },
      };
    }
    if ((list.entries || []).length >= MAX_ROSTER_ENTRIES) return bad(400, `Max ${MAX_ROSTER_ENTRIES} wallets per list.`);
    const entry = {
      id: newId(),
      wallet: addr.address,
      ...tagFields({ ...body, promised: promised.promised }),
      promised: promised.promised,
      addedAt: now(),
      addedBy: actor,
      updatedAt: now(),
      updatedBy: actor,
    };
    list.entries = [...(list.entries || []), entry];
    list.updatedAt = entry.updatedAt;
    list.updatedBy = actor;
    await putJSON(dataKey(list.id), list);
    const index = await loadIndex();
    await saveIndex(index.map((l) => (l.id === list.id ? { ...l, updatedAt: list.updatedAt, updatedBy: actor } : l)));
    await audit(actor, "collab-entry-add", { listId: list.id, wallet: entry.wallet, person: entry.person, founder: entry.founder, project: entry.project, promised: entry.promised });
    return { status: 200, body: await snapshot() };
  }

  if (method === "POST" && op === "edit-entry") {
    const list = await loadList(body.id);
    if (!list) return bad(404, "No such list.");
    const entry = (list.entries || []).find((e) => e.id === body.entryId);
    if (!entry) return bad(404, "No such row.");
    if (body.wallet !== undefined) {
      const addr = normalizeAddress(body.wallet);
      if (!addr.ok) return bad(400, addr.error);
      const clash = (list.entries || []).find((e) => e.wallet === addr.address && e.id !== entry.id);
      if (clash) return { status: 409, body: { error: "That wallet is already on this list.", duplicate: true, existing: { wallet: clash.wallet, ...tagFields(clash) } } };
      entry.wallet = addr.address;
    }
    if (body.promised !== undefined) {
      const promised = parsePromised(body.promised);
      if (!promised.ok) return bad(400, promised.error);
      entry.promised = promised.promised;
    }
    for (const f of ["person", "founder", "project", "note"]) {
      if (body[f] !== undefined) entry[f] = tagFields({ [f]: body[f] })[f];
    }
    entry.updatedAt = now();
    entry.updatedBy = actor;
    list.updatedAt = entry.updatedAt;
    list.updatedBy = actor;
    await putJSON(dataKey(list.id), list);
    await audit(actor, "collab-entry-edit", { listId: list.id, entryId: entry.id, wallet: entry.wallet });
    return { status: 200, body: await snapshot() };
  }

  if (method === "POST" && op === "delete-entry") {
    const list = await loadList(body.id);
    if (!list) return bad(404, "No such list.");
    const before = list.entries || [];
    const entry = before.find((e) => e.id === body.entryId);
    if (!entry) return bad(404, "No such row.");
    list.entries = before.filter((e) => e.id !== entry.id);
    list.updatedAt = now();
    list.updatedBy = actor;
    await putJSON(dataKey(list.id), list);
    await audit(actor, "collab-entry-delete", { listId: list.id, entryId: entry.id, wallet: entry.wallet });
    return { status: 200, body: await snapshot() };
  }

  if (method === "POST" && op === "preview-csv") {
    const parsed = parseCsvText(body.csv);
    if (!parsed.ok) return bad(400, parsed.error);
    const list = body.id ? await loadList(body.id) : { entries: [] };
    if (body.id && !list) return bad(404, "No such list.");
    const rows = previewCsvRows(parsed.rows, list.entries || []);
    return {
      status: 200,
      body: {
        rows,
        okCount: rows.filter((r) => r.status === "ok").length,
        invalidCount: rows.filter((r) => r.status === "invalid").length,
        duplicateCount: rows.filter((r) => r.status === "duplicate").length,
      },
    };
  }

  if (method === "POST" && op === "import-csv") {
    const list = await loadList(body.id);
    if (!list) return bad(404, "No such list.");
    const parsed = parseCsvText(body.csv);
    if (!parsed.ok) return bad(400, parsed.error);
    const rows = previewCsvRows(parsed.rows, list.entries || []);
    const replaceDups = body.replaceDuplicates === true;
    const incoming = [];
    const skipped = [];
    const replaced = [];
    const invalid = [];
    for (const r of rows) {
      if (r.status === "invalid") { invalid.push(r); continue; }
      if (r.status === "duplicate") {
        if (replaceDups && r.existingInList) {
          incoming.push(r);
          replaced.push(r);
        } else {
          skipped.push(r);
        }
        continue;
      }
      incoming.push(r);
    }
    // last row wins within this import for the same wallet
    const byW = new Map();
    for (const r of incoming) byW.set(r.wallet, r);
    const add = [...byW.values()].filter((r) => r.status === "ok");
    const upd = [...byW.values()].filter((r) => r.status === "duplicate" && replaceDups);
    if ((list.entries || []).length + add.length > MAX_ROSTER_ENTRIES) return bad(400, `Max ${MAX_ROSTER_ENTRIES} wallets per list.`);
    const at = now();
    for (const r of upd) {
      const e = list.entries.find((x) => x.wallet === r.wallet);
      if (!e) continue;
      Object.assign(e, tagFields(r), { promised: r.promised, updatedAt: at, updatedBy: actor });
    }
    for (const r of add) {
      list.entries.push({
        id: newId(),
        wallet: r.wallet,
        ...tagFields(r),
        promised: r.promised,
        addedAt: at,
        addedBy: actor,
        updatedAt: at,
        updatedBy: actor,
      });
    }
    list.updatedAt = at;
    list.updatedBy = actor;
    await putJSON(dataKey(list.id), list);
    const index = await loadIndex();
    await saveIndex(index.map((l) => (l.id === list.id ? { ...l, updatedAt: at, updatedBy: actor } : l)));
    await audit(actor, "collab-import", { listId: list.id, added: add.length, replaced: upd.length, skipped: skipped.length, invalid: invalid.length });
    return { status: 200, body: { ...(await snapshot()), imported: { added: add.length, replaced: upd.length, skipped: skipped.length, invalid: invalid.length } } };
  }

  if (method === "POST" && op === "upsert-commitment") {
    const kind = String(body.kind || "").trim().toLowerCase();
    if (!COMMITMENT_KINDS.includes(kind)) return bad(400, "Kind must be project, founder, or person.");
    const name = clip(body.name, NAME_MAX);
    if (!name) return bad(400, "Give this commitment a name.");
    const promised = parsePromised(body.promised, { required: true });
    if (!promised.ok) return bad(400, promised.error);
    const items = await loadCommitments();
    const existing = body.commitmentId
      ? items.find((c) => c.id === body.commitmentId)
      : items.find((c) => c.kind === kind && nameKey(c.name) === nameKey(name));
    const others = items.filter((c) => c !== existing);
    if (!existing && items.length >= MAX_COMMITMENTS) return bad(400, `Max ${MAX_COMMITMENTS} commitments.`);
    if (others.some((c) => c.kind === kind && nameKey(c.name) === nameKey(name) && c.id !== existing?.id)) {
      return bad(409, `A ${kind} commitment named "${name}" already exists.`);
    }
    const meta = await loadMeta();
    const nextProjectPromised = others
      .filter((c) => c.kind === "project")
      .reduce((t, c) => t + c.promised, 0) + (kind === "project" ? promised.promised : 0);
    if (kind === "project" && nextProjectPromised > meta.pool && !body.override) {
      return { status: 409, body: overPoolBody(meta.pool, nextProjectPromised - promised.promised + (existing?.kind === "project" ? existing.promised : 0), nextProjectPromised) };
    }
    const note = body.note !== undefined ? clip(body.note, NOTE_MAX) : (existing?.note || "");
    const at = now();
    if (existing) {
      existing.kind = kind;
      existing.name = name;
      existing.promised = promised.promised;
      existing.note = note;
      existing.updatedAt = at;
      existing.updatedBy = actor;
    } else {
      items.push({ id: newId(), kind, name, promised: promised.promised, note, createdAt: at, createdBy: actor, updatedAt: at, updatedBy: actor });
    }
    await saveCommitments(items);
    await audit(actor, existing ? "collab-commitment-edit" : "collab-commitment-create", { kind, name, promised: promised.promised, override: !!body.override });
    return { status: 200, body: await snapshot() };
  }

  if (method === "POST" && op === "delete-commitment") {
    if (!body.confirm) return bad(400, "Confirm deleting this commitment.");
    const items = await loadCommitments();
    const existing = items.find((c) => c.id === body.commitmentId);
    if (!existing) return bad(404, "No such commitment.");
    await saveCommitments(items.filter((c) => c.id !== existing.id));
    await audit(actor, "collab-commitment-delete", { id: existing.id, kind: existing.kind, name: existing.name, promised: existing.promised });
    return { status: 200, body: await snapshot() };
  }

  if (method === "GET" && op === "export") {
    const snap = await snapshot();
    const listId = String(query?.get?.("id") || body.id || "");
    const list = listId ? snap.lists.find((l) => l.id === listId) : null;
    const entries = list ? list.entries : snap.lists.flatMap((l) => l.entries.map((e) => ({ ...e, list: l.name })));
    return {
      status: 200,
      body: {
        entriesCsv: entriesToCsv(entries),
        commitmentsCsv: commitmentsToCsv(snap.summary.commitments),
        poolCsv: poolSummaryToCsv(snap.summary, snap.pool.total),
        fileBase: list ? `collab_${list.name.replace(/[^a-zA-Z0-9]+/g, "_")}` : "collab_all",
      },
    };
  }

  return bad(404, "Unknown collab action.");
}

