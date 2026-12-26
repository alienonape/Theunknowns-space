import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { _useMemoryStore, listKeys, getJSON } from "./admin-store.mjs";
import { adminDispatch } from "./admin-core.mjs";
import {
  DEFAULT_POOL,
  commitmentsToCsv,
  entriesToCsv,
  normalizeAddress,
  parseCsvText,
  poolSummaryToCsv,
  previewCsvRows,
} from "./collab-rosters.mjs";

beforeEach(() => {
  _useMemoryStore(true);
  delete process.env.ADMIN_API_KEY;
  delete process.env.ADMIN_APP;
  delete process.env.DISABLE_PUBLIC_ADMIN;
});

const KEY = "k".repeat(43);
const H = { "x-admin-key": KEY };
const auth = () => { process.env.ADMIN_API_KEY = KEY; };
const call = (method, body, query) => adminDispatch({ method, action: "collabs", body, query, headers: H });
const post = (op, body = {}) => call("POST", { op, ...body });
const get = (op = "snapshot") => call("GET", {}, new URLSearchParams({ op }));
const A = (n) => "0x" + n.toString(16).padStart(40, "0");
// EIP-55 mixed-case example (known good checksum)
const CHECKSUMMED = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const CHECKSUM_LC = CHECKSUMMED.toLowerCase();

test("normalizeAddress: lowercase, uppercase, and EIP-55; reject bad checksum and junk", () => {
  assert.deepEqual(normalizeAddress(CHECKSUM_LC), { ok: true, address: CHECKSUM_LC });
  assert.deepEqual(normalizeAddress(CHECKSUMMED.toUpperCase()), { ok: true, address: CHECKSUM_LC });
  assert.deepEqual(normalizeAddress(CHECKSUMMED), { ok: true, address: CHECKSUM_LC });
  const broken = CHECKSUMMED.slice(0, 4) + (CHECKSUMMED[4] === "e" ? "E" : "e") + CHECKSUMMED.slice(5);
  assert.equal(normalizeAddress(broken).ok, false);
  assert.equal(normalizeAddress("0x123").ok, false);
  assert.equal(normalizeAddress("not-an-address").ok, false);
});

test("parseCsvText: case-insensitive headers, missing optional columns, quotes, no header", () => {
  const withHead = parseCsvText(`Wallet,Person,Project\n${A(1)},Ada,Signal\n"${A(2)}","Bo,b","Void"`);
  assert.equal(withHead.ok, true);
  assert.equal(withHead.rows.length, 2);
  assert.deepEqual(withHead.rows[0], { line: 2, wallet: A(1), person: "Ada", founder: "", project: "Signal", note: "", promised: "" });
  assert.equal(withHead.rows[1].person, "Bo,b");
  const partial = parseCsvText(`address,note,promised\n${A(3)},hello,4`);
  assert.equal(partial.rows[0].promised, "4");
  assert.equal(partial.rows[0].person, "");
  const noHead = parseCsvText(`${A(4)}\n${A(5)}`);
  assert.equal(noHead.rows[0].wallet, A(4));
  const bad = parseCsvText(`person,project\nAda,Signal`);
  assert.equal(bad.ok, false);
});

test("previewCsvRows flags invalid and duplicates, and shows existing tags", () => {
  const existing = [{ wallet: A(1), person: "Ada", founder: "Founder A", project: "Signal", note: "keep", promised: 2 }];
  const rows = previewCsvRows([
    { line: 2, wallet: A(1), person: "Ada 2", founder: "", project: "Other", note: "", promised: "" },
    { line: 3, wallet: "nope", person: "", founder: "", project: "", note: "", promised: "" },
    { line: 4, wallet: A(2), person: "Bo", founder: "", project: "Void", note: "", promised: "3" },
    { line: 5, wallet: A(2), person: "Bo again", founder: "", project: "Void", note: "", promised: "1" },
  ], existing);
  assert.equal(rows[0].status, "duplicate");
  assert.equal(rows[0].existing.person, "Ada");
  assert.equal(rows[0].existing.project, "Signal");
  assert.equal(rows[1].status, "invalid");
  assert.equal(rows[2].status, "ok");
  assert.equal(rows[2].promised, 3);
  assert.equal(rows[3].status, "duplicate");
  assert.equal(rows[3].existing.person, "Bo");
});

test("admin collabs: unauthenticated is 401; CLI can create a list and add a wallet", async () => {
  assert.equal((await adminDispatch({ method: "GET", action: "collabs", headers: {} })).status, 401);
  auth();
  const created = await post("create-list", { name: "Founder friends" });
  assert.equal(created.status, 200, created.body.error);
  assert.equal(created.body.lists.length, 1);
  assert.equal(created.body.lists[0].name, "Founder friends");
  assert.equal(created.body.pool.total, DEFAULT_POOL);
  const id = created.body.listId;
  const add = await post("add-entry", { id, wallet: CHECKSUMMED, person: "Ada", founder: "Founder A", project: "Signal", note: "intro", promised: 0 });
  assert.equal(add.status, 200, add.body.error);
  assert.equal(add.body.lists[0].entries[0].wallet, CHECKSUM_LC);
  assert.equal(add.body.summary.filled, 1);
  const dup = await post("add-entry", { id, wallet: CHECKSUM_LC, person: "Other" });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.duplicate, true);
  assert.equal(dup.body.existing.person, "Ada");
  assert.equal(dup.body.existing.founder, "Founder A");
});

test("commitments, pool tracker, over-pool confirm, and submitted/remaining", async () => {
  auth();
  const list = await post("create-list", { name: "Batch 1" });
  const id = list.body.listId;
  await post("add-entry", { id, wallet: A(1), person: "Ada", founder: "F1", project: "Signal" });
  await post("add-entry", { id, wallet: A(2), person: "Bo", founder: "F1", project: "Signal" });
  await post("add-entry", { id, wallet: A(3), person: "Cy", founder: "F2", project: "Void" });

  const over = await post("upsert-commitment", { kind: "project", name: "Signal", promised: 400 });
  assert.equal(over.status, 409);
  assert.equal(over.body.overPool, true);
  assert.equal(over.body.pool, 333);
  assert.equal(over.body.nextPromised, 400);

  const ok = await post("upsert-commitment", { kind: "project", name: "Signal", promised: 10, note: "includes 1 founder spot" });
  assert.equal(ok.status, 200, ok.body.error);
  await post("upsert-commitment", { kind: "project", name: "Void", promised: 5 });
  await post("upsert-commitment", { kind: "founder", name: "F1", promised: 4 });
  await post("upsert-commitment", { kind: "person", name: "Ada", promised: 1 });

  const snap = (await get()).body;
  assert.equal(snap.summary.promised, 15, "pool promised is the sum of project commitments");
  assert.equal(snap.summary.promisedByKind.founder, 4);
  assert.equal(snap.summary.promisedByKind.person, 1);
  assert.equal(snap.summary.filled, 3);
  assert.equal(snap.summary.remaining, 333 - 15);
  assert.equal(snap.summary.unfilled, 15 - 3);
  const signal = snap.summary.commitments.find((c) => c.kind === "project" && c.name === "Signal");
  assert.deepEqual([signal.promised, signal.submitted, signal.remaining, signal.over], [10, 2, 8, false]);
  const tight = await post("upsert-commitment", { kind: "project", name: "Tiny", promised: 0 });
  assert.equal(tight.status, 200);
  // over-submit highlight
  await post("upsert-commitment", { kind: "project", name: "Tiny", promised: 1 });
  // add enough wallets tagged Tiny? skip — mark Signal over by lowering promise
  const low = await post("upsert-commitment", { kind: "founder", name: "F1", promised: 1 });
  assert.equal(low.status, 200);
  const f1 = (await get()).body.summary.commitments.find((c) => c.kind === "founder" && c.name === "F1");
  assert.equal(f1.submitted, 2);
  assert.equal(f1.over, true);
  assert.equal(f1.remaining, -1);

  const forced = await post("upsert-commitment", { kind: "project", name: "Huge", promised: 400, override: true });
  assert.equal(forced.status, 200, forced.body.error);
  assert.equal(forced.body.summary.overPool, true);
  assert.ok(forced.body.summary.promised > forced.body.pool.total);
});

test("rename/delete list with confirm; edit/delete row; import csv; no credit grant keys written", async () => {
  auth();
  const a = await post("create-list", { name: "One" });
  const id = a.body.listId;
  const no = await post("delete-list", { id });
  assert.equal(no.status, 400);
  const yes = await post("delete-list", { id, confirm: true });
  assert.equal(yes.status, 200);
  assert.equal(yes.body.lists.length, 0);

  const b = await post("create-list", { name: "Two" });
  const id2 = b.body.listId;
  const clash = await post("create-list", { name: "two" });
  assert.equal(clash.status, 409);
  const ren = await post("rename-list", { id: id2, name: "Partners" });
  assert.equal(ren.body.lists[0].name, "Partners");

  await post("add-entry", { id: id2, wallet: A(1), person: "Ada", project: "Signal" });
  const entryId = (await get()).body.lists[0].entries[0].id;
  const ed = await post("edit-entry", { id: id2, entryId, founder: "F1", promised: 2, note: "updated" });
  const row = ed.body.lists[0].entries[0];
  assert.deepEqual([row.founder, row.promised, row.note, row.person], ["F1", 2, "updated", "Ada"]);
  const del = await post("delete-entry", { id: id2, entryId });
  assert.equal(del.body.lists[0].entries.length, 0);

  const csv = `wallet,person,founder,project,note,promised\n${A(1)},Ada,F1,Signal,hi,0\n${A(2)},Bo,F1,Signal,,1\nbad,x,x,x,,\n${A(1)},Ada2,F1,Signal,,0`;
  const preview = await post("preview-csv", { id: id2, csv });
  assert.equal(preview.body.okCount, 2);
  assert.equal(preview.body.invalidCount, 1);
  assert.equal(preview.body.duplicateCount, 1);
  const imp = await post("import-csv", { id: id2, csv });
  assert.equal(imp.status, 200, imp.body.error);
  assert.deepEqual(imp.body.imported, { added: 2, replaced: 0, skipped: 1, invalid: 1 });
  assert.equal(imp.body.lists[0].entries.length, 2);
  const imp2 = await post("import-csv", { id: id2, csv, replaceDuplicates: true });
  assert.equal(imp2.body.imported.replaced, 2);
  assert.equal(imp2.body.lists[0].entries.find((e) => e.wallet === A(1)).person, "Ada2");

  const keys = await listKeys("rosters/");
  assert.ok(keys.length);
  assert.ok(keys.every((k) => k.startsWith("rosters/")));
  assert.deepEqual(await listKeys("lists/"), []);
  assert.deepEqual(await listKeys("grants/"), []);
  assert.deepEqual(await listKeys("ledger/"), []);
  assert.equal(await getJSON("lists/partners.json"), null);
});

test("exports include entries, commitments, and the pool summary", async () => {
  auth();
  await post("create-list", { name: "Ex" });
  const id = (await get()).body.lists[0].id;
  await post("add-entry", { id, wallet: A(1), person: "Ada", founder: "F1", project: "Signal", note: "x,y", promised: 1 });
  await post("upsert-commitment", { kind: "project", name: "Signal", promised: 10, note: "includes 1 founder spot" });
  const exp = await call("GET", {}, new URLSearchParams({ op: "export", id }));
  assert.equal(exp.status, 200);
  assert.match(exp.body.entriesCsv, /^wallet,person,founder,project,note,promised\n/);
  assert.match(exp.body.entriesCsv, /"x,y"/);
  assert.match(exp.body.commitmentsCsv, /project,Signal,10,1,9,includes 1 founder spot/);
  assert.match(exp.body.poolCsv, /pool,333/);
  assert.match(exp.body.poolCsv, /promised,10/);
  assert.match(exp.body.poolCsv, /filled,1/);
  assert.match(exp.body.poolCsv, /remaining,323/);
  assert.match(exp.body.poolCsv, /unfilled,9/);
  const snap = (await get()).body;
  const built = entriesToCsv(snap.lists[0].entries) + commitmentsToCsv(snap.summary.commitments) + poolSummaryToCsv(snap.summary, snap.pool.total);
  assert.ok(built.includes("wallet,person"));
});

test("set-pool is editable and shrinking below promised needs override", async () => {
  auth();
  await post("upsert-commitment", { kind: "project", name: "Signal", promised: 20 });
  const no = await post("set-pool", { total: 10 });
  assert.equal(no.status, 409);
  assert.equal(no.body.overPool, true);
  const yes = await post("set-pool", { total: 10, override: true });
  assert.equal(yes.status, 200);
  assert.equal(yes.body.pool.total, 10);
  assert.equal(yes.body.summary.remaining, -10);
  const back = await post("set-pool", { total: 333 });
  assert.equal(back.body.pool.total, 333);
});

test("DISABLE_PUBLIC_ADMIN 404s public admin, ADMIN_APP keeps it on, tracking does not credit", async () => {
  auth();
  process.env.DISABLE_PUBLIC_ADMIN = "1";
  assert.equal((await adminDispatch({ method: "GET", action: "collabs", headers: H })).status, 404);
  assert.equal((await adminDispatch({ method: "GET", action: "lists", headers: H })).status, 404);
  assert.equal((await adminDispatch({ method: "POST", action: "topup", headers: H, body: { address: A(1), credits: 1, reason: "x" } })).status, 404);
  process.env.ADMIN_APP = "1";
  const r = await adminDispatch({ method: "GET", action: "collabs", headers: H });
  assert.equal(r.status, 200, r.body.error);
  assert.equal(r.body.summary.filled, 0);
});

test("CSV export neutralizes spreadsheet formulas", async () => {
  const { csvEscape } = await import("./collab-rosters.mjs");
  assert.equal(csvEscape("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvEscape("+1"), `"'+1"`);
  assert.equal(csvEscape("-2"), `"'-2"`);
  assert.equal(csvEscape("@cmd"), `"'@cmd"`);
  assert.equal(csvEscape("0xabc"), "0xabc");
  assert.equal(csvEscape(37), "37");
  assert.equal(csvEscape("a,b"), `"a,b"`);
});

test("admin nonce/login are rate limited per IP", async () => {
  process.env.ADMIN_APP = "1";
  let status = 0;
  for (let i = 0; i < 31; i++) status = (await adminDispatch({ method: "POST", action: "nonce", body: { wallet: "0x" + "2".repeat(40) }, headers: { "x-forwarded-for": "9.9.9.9" } })).status;
  assert.equal(status, 429);
  delete process.env.ADMIN_APP;
});
