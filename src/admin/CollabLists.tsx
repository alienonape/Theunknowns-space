import { useCallback, useEffect, useMemo, useState } from "react";

type Entry = { id: string; wallet: string; person: string; founder: string; project: string; note: string; promised: number };
type Commitment = { id: string; kind: "project" | "founder" | "person"; name: string; promised: number; submitted: number; remaining: number; over: boolean; note?: string };
type List = { id: string; name: string; entries: Entry[]; count: number; createdAt?: number; updatedAt?: number };
type Snapshot = {
  pool: { total: number };
  lists: List[];
  summary: {
    pool: number; promised: number; promisedByKind: { project: number; founder: number; person: number };
    filled: number; entries: number; remaining: number; unfilled: number; overPool: boolean; commitments: Commitment[];
  };
};
type PreviewRow = { line: number; wallet: string; person: string; founder: string; project: string; note: string; promised: number; status: "ok" | "invalid" | "duplicate"; error?: string; existing?: Partial<Entry> };

const short = (a: string) => (a && a.startsWith("0x") ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

async function api<T = Record<string, unknown>>(path: string, opts: { method?: string; body?: unknown; session?: string } = {}) {
  const res = await fetch(`/api/admin/${path}`, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; overPool?: boolean; nextPromised?: number; pool?: number; duplicate?: boolean; existing?: Partial<Entry> };
  return { status: res.status, data };
}

function download(name: string, text: string) {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function projectCounts(entries: Entry[]) {
  const m = new Map<string, number>();
  for (const e of entries) {
    const k = e.project || "(untagged)";
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m.entries()].map(([project, count]) => ({ project, count })).sort((a, b) => b.count - a.count || a.project.localeCompare(b.project));
}

export function CollabLists({ session }: { session: string }) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [listId, setListId] = useState("");
  const [newName, setNewName] = useState("");
  const [rename, setRename] = useState("");
  const [poolEdit, setPoolEdit] = useState("");
  const [entry, setEntry] = useState({ wallet: "", person: "", founder: "", project: "", note: "", promised: "" });
  const [dupMsg, setDupMsg] = useState("");
  const [filter, setFilter] = useState({ q: "", person: "", founder: "", project: "" });
  const [editing, setEditing] = useState<Record<string, Partial<Entry>>>({});
  const [csvText, setCsvText] = useState("");
  const [preview, setPreview] = useState<{ rows: PreviewRow[]; okCount: number; invalidCount: number; duplicateCount: number } | null>(null);
  const [replaceDups, setReplaceDups] = useState(false);
  const [commitForm, setCommitForm] = useState({ kind: "project" as Commitment["kind"], name: "", promised: "", note: "" });
  const [editingCommit, setEditingCommit] = useState<string>("");

  const load = useCallback(async () => {
    const r = await api<Snapshot>("collabs", { session });
    if (r.status === 200) {
      setSnap(r.data as Snapshot);
      setErr("");
      setListId((id) => id || r.data.lists[0]?.id || "");
      setPoolEdit(String(r.data.pool.total));
    } else setErr(r.data.error || `Could not load lists (HTTP ${r.status}).`);
  }, [session]);

  useEffect(() => { void load(); }, [load]);

  async function run(op: string, body: Record<string, unknown> = {}, { confirmText, okText }: { confirmText?: string; okText?: string } = {}) {
    if (confirmText && !confirm(confirmText)) return null;
    setBusy(true);
    setErr("");
    const r = await api<Snapshot>("collabs", { session, body: { op, ...body } });
    setBusy(false);
    if (r.status === 409 && r.data.overPool) {
      if (confirm(`${r.data.error || "This would go over the pool."}\n\nOverride and save anyway?`)) {
        return await run(op, { ...body, override: true }, { okText });
      }
      setErr(r.data.error || "Over the pool.");
      return r;
    }
    if (r.status === 409 && r.data.duplicate) {
      const e = r.data.existing;
      setDupMsg(`That wallet is already on this list${e ? ` — person: ${e.person || "—"}, founder: ${e.founder || "—"}, project: ${e.project || "—"}` : ""}.`);
      return r;
    }
    if (r.status !== 200) {
      setErr(r.data.error || `Request failed (HTTP ${r.status}).`);
      return r;
    }
    setSnap(r.data as Snapshot);
    if (typeof (r.data as Snapshot & { listId?: string }).listId === "string") setListId((r.data as Snapshot & { listId?: string }).listId!);
    setNote(okText || "");
    setDupMsg("");
    return r;
  }

  const list = snap?.lists.find((l) => l.id === listId) || snap?.lists[0] || null;
  useEffect(() => {
    if (list && !rename) setRename(list.name);
  }, [list?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const rows = list?.entries || [];
    const q = filter.q.trim().toLowerCase();
    return rows.filter((e) => {
      if (filter.person && e.person !== filter.person) return false;
      if (filter.founder && e.founder !== filter.founder) return false;
      if (filter.project && e.project !== filter.project) return false;
      if (!q) return true;
      return [e.wallet, e.person, e.founder, e.project, e.note].some((v) => String(v || "").toLowerCase().includes(q));
    });
  }, [list, filter]);

  const people = [...new Set((list?.entries || []).map((e) => e.person).filter(Boolean))].sort();
  const founders = [...new Set((list?.entries || []).map((e) => e.founder).filter(Boolean))].sort();
  const projects = [...new Set((list?.entries || []).map((e) => e.project).filter(Boolean))].sort();
  const counts = projectCounts(filtered);
  const s = snap?.summary;
  const commitments = s?.commitments || [];

  async function doExport(which: "full" | "filtered" | "commitments") {
    if (!snap) return;
    const path = list ? `collabs?op=export&id=${encodeURIComponent(list.id)}` : "collabs?op=export";
    const r = await api<{ entriesCsv: string; commitmentsCsv: string; poolCsv: string; fileBase: string }>(path, { session });
    if (r.status !== 200) { setErr(r.data.error || "Export failed."); return; }
    if (which === "commitments") {
      download("collab_commitments.csv", r.data.commitmentsCsv + "\n" + r.data.poolCsv);
      return;
    }
    if (which === "filtered") {
      const head = "wallet,person,founder,project,note,promised";
      const esc = (v: unknown) => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const csv = [head, ...filtered.map((e) => [e.wallet, e.person, e.founder, e.project, e.note, e.promised ?? 0].map(esc).join(","))].join("\n") + "\n";
      download(`${(list?.name || "collab").replace(/[^a-zA-Z0-9]+/g, "_")}_filtered.csv`, csv);
      download("collab_commitments.csv", r.data.commitmentsCsv);
      download("collab_pool.csv", r.data.poolCsv);
      return;
    }
    download(`${r.data.fileBase}.csv`, r.data.entriesCsv);
    download("collab_commitments.csv", r.data.commitmentsCsv);
    download("collab_pool.csv", r.data.poolCsv);
  }

  return (
    <section className="card collabs" data-testid="admin-collabs">
      <h2>Wallets &amp; Collabs</h2>
      <p className="dim">Tracking only. Nothing here grants credits, passes, or allowlist access.</p>
      {err ? <p className="err" data-testid="collabs-error">{err}</p> : null}
      {note ? <p className="dim" data-testid="collabs-note">{note}</p> : null}
      {!snap || !s ? <p className="dim">Loading…</p> : (
        <>
          <div className="kpis" data-testid="collabs-pool">
            <div className={`kpi${s.overPool ? " over" : ""}`}>
              <label className="pool-edit">Total pool
                <input data-testid="pool-total" type="number" min={0} value={poolEdit} onChange={(e) => setPoolEdit(e.target.value)} />
              </label>
              <button type="button" className="btn tiny" data-testid="pool-save" disabled={busy} onClick={() => void run("set-pool", { total: Number(poolEdit) }, { okText: `Pool set to ${poolEdit}.` })}>Save pool</button>
            </div>
            <div className={`kpi${s.overPool ? " over" : ""}`}><b data-testid="pool-promised">{s.promised}</b><span>Promised so far</span><small>Sum of project commitments</small></div>
            <div className="kpi"><b data-testid="pool-filled">{s.filled}</b><span>Filled</span><small>{s.entries} wallet{s.entries === 1 ? "" : "s"} submitted</small></div>
            <div className={`kpi${s.remaining < 0 ? " over" : ""}`}><b data-testid="pool-remaining">{s.remaining}</b><span>Remaining</span><small>Pool minus promised</small></div>
            <div className={`kpi${s.unfilled < 0 ? " over" : ""}`}><b data-testid="pool-unfilled">{s.unfilled}</b><span>Unfilled</span><small>Promised minus filled</small></div>
          </div>
          <p className="dim">Founder promised {s.promisedByKind.founder} · person promised {s.promisedByKind.person} (sub-tracking; these can overlap project spots and are not added into the pool total).</p>

          <div className="collabs-lists">
            <label>List
              <select data-testid="collabs-list" value={list?.id || ""} onChange={(e) => { setListId(e.target.value); setPreview(null); setRename(snap.lists.find((l) => l.id === e.target.value)?.name || ""); }}>
                {snap.lists.length === 0 ? <option value="">No lists yet</option> : snap.lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.count})</option>)}
              </select>
            </label>
            <label>New list
              <span className="inline-row">
                <input data-testid="collabs-new-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Founder friends" />
                <button type="button" className="btn tiny" data-testid="collabs-create" disabled={busy || !newName.trim()} onClick={async () => { const r = await run("create-list", { name: newName.trim() }, { okText: `Created ${newName.trim()}.` }); if (r?.status === 200) setNewName(""); }}>Create</button>
              </span>
            </label>
            {list ? (
              <>
                <label>Rename
                  <span className="inline-row">
                    <input data-testid="collabs-rename" value={rename} onChange={(e) => setRename(e.target.value)} />
                    <button type="button" className="btn tiny" data-testid="collabs-rename-save" disabled={busy || !rename.trim() || rename.trim() === list.name} onClick={() => void run("rename-list", { id: list.id, name: rename.trim() }, { okText: `Renamed to ${rename.trim()}.` })}>Rename</button>
                  </span>
                </label>
                <button type="button" className="btn tiny" data-testid="collabs-delete-list" disabled={busy} onClick={() => void run("delete-list", { id: list.id, confirm: true }, { confirmText: `Delete list “${list.name}” and all of its wallets? This cannot be undone.`, okText: `Deleted ${list.name}.` })}>Delete list</button>
              </>
            ) : null}
          </div>

          <h3>Commitments</h3>
          <p className="dim">Set how many spots were promised to each project, founder, and person. Submitted is how many wallets on the lists are tagged with that name. Remaining highlights when you are over.</p>
          <div className="commit-form">
            <label>Kind
              <select data-testid="commit-kind" value={commitForm.kind} onChange={(e) => setCommitForm({ ...commitForm, kind: e.target.value as Commitment["kind"] })}>
                <option value="project">Project</option>
                <option value="founder">Founder</option>
                <option value="person">Person</option>
              </select>
            </label>
            <label>Name<input data-testid="commit-name" value={commitForm.name} onChange={(e) => setCommitForm({ ...commitForm, name: e.target.value })} placeholder="e.g. Signal" /></label>
            <label>Promised<input data-testid="commit-promised" type="number" min={0} value={commitForm.promised} onChange={(e) => setCommitForm({ ...commitForm, promised: e.target.value })} /></label>
            <label>Note (optional)<input data-testid="commit-note" value={commitForm.note} onChange={(e) => setCommitForm({ ...commitForm, note: e.target.value })} placeholder="e.g. includes 1 founder spot" /></label>
            <button type="button" className="btn primary tiny" data-testid="commit-save" disabled={busy || !commitForm.name.trim() || commitForm.promised === ""} onClick={async () => {
              const r = await run("upsert-commitment", { kind: commitForm.kind, name: commitForm.name.trim(), promised: Number(commitForm.promised), note: commitForm.note.trim() }, { okText: `Saved ${commitForm.kind} commitment for ${commitForm.name.trim()}.` });
              if (r?.status === 200) setCommitForm({ ...commitForm, name: "", promised: "", note: "" });
            }}>Add / update</button>
          </div>
          {(["project", "founder", "person"] as const).map((kind) => {
            const rows = commitments.filter((c) => c.kind === kind);
            return (
              <div key={kind} className="commit-block" data-testid={`commits-${kind}`}>
                <h4>{kind[0].toUpperCase() + kind.slice(1)}s</h4>
                <div className="tbl-wrap">
                  <table className="tbl">
                    <thead><tr><th>Name</th><th>Promised</th><th>Wallets submitted</th><th>Remaining</th><th>Note</th><th></th></tr></thead>
                    <tbody>
                      {rows.length === 0 ? <tr><td colSpan={6} className="dim">None yet.</td></tr> : rows.map((c) => (
                        <tr key={c.id} data-testid={`commit-${c.id}`} className={c.over ? "over" : ""}>
                          <td>{editingCommit === c.id ? <input defaultValue={c.name} data-testid={`commit-edit-name-${c.id}`} onChange={(e) => { (c as Commitment & { _name?: string })._name = e.target.value; }} /> : c.name}</td>
                          <td>{editingCommit === c.id ? <input type="number" min={0} defaultValue={c.promised} data-testid={`commit-edit-promised-${c.id}`} onChange={(e) => { (c as Commitment & { _promised?: string })._promised = e.target.value; }} /> : c.promised}</td>
                          <td>{c.submitted}</td>
                          <td className={c.over ? "err" : ""}>{c.remaining}</td>
                          <td>{editingCommit === c.id ? <input defaultValue={c.note || ""} data-testid={`commit-edit-note-${c.id}`} onChange={(e) => { (c as Commitment & { _note?: string })._note = e.target.value; }} /> : (c.note || "—")}</td>
                          <td className="nowrap">
                            {editingCommit === c.id ? (
                              <>
                                <button type="button" className="btn tiny" data-testid={`commit-save-${c.id}`} disabled={busy} onClick={() => {
                                  const name = (c as Commitment & { _name?: string })._name ?? c.name;
                                  const promised = Number((c as Commitment & { _promised?: string })._promised ?? c.promised);
                                  const note = (c as Commitment & { _note?: string })._note ?? c.note ?? "";
                                  void run("upsert-commitment", { commitmentId: c.id, kind, name, promised, note }, { okText: `Updated ${name}.` }).then((r) => { if (r?.status === 200) setEditingCommit(""); });
                                }}>Save</button>
                                <button type="button" className="btn tiny" onClick={() => setEditingCommit("")}>Cancel</button>
                              </>
                            ) : (
                              <>
                                <button type="button" className="btn tiny" data-testid={`commit-edit-${c.id}`} onClick={() => setEditingCommit(c.id)}>Edit</button>
                                <button type="button" className="btn tiny" data-testid={`commit-del-${c.id}`} disabled={busy} onClick={() => void run("delete-commitment", { commitmentId: c.id, confirm: true }, { confirmText: `Delete the ${kind} commitment for “${c.name}”?`, okText: `Deleted ${c.name}.` })}>Delete</button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}

          {list ? (
            <>
              <h3>Manual entry</h3>
              <div className="entry-form">
                <label>Wallet<input data-testid="entry-wallet" value={entry.wallet} onChange={(e) => setEntry({ ...entry, wallet: e.target.value })} placeholder="0x…" spellCheck={false} /></label>
                <label>Person<input data-testid="entry-person" value={entry.person} onChange={(e) => setEntry({ ...entry, person: e.target.value })} /></label>
                <label>Founder<input data-testid="entry-founder" value={entry.founder} onChange={(e) => setEntry({ ...entry, founder: e.target.value })} /></label>
                <label>Project<input data-testid="entry-project" value={entry.project} onChange={(e) => setEntry({ ...entry, project: e.target.value })} /></label>
                <label>Note (optional)<input data-testid="entry-note" value={entry.note} onChange={(e) => setEntry({ ...entry, note: e.target.value })} /></label>
                <label>Promised (optional)<input data-testid="entry-promised" type="number" min={0} value={entry.promised} onChange={(e) => setEntry({ ...entry, promised: e.target.value })} /></label>
                <button type="button" className="btn primary" data-testid="entry-add" disabled={busy || !entry.wallet.trim()} onClick={async () => {
                  const r = await run("add-entry", { id: list.id, ...entry, promised: entry.promised === "" ? 0 : Number(entry.promised) }, { okText: `Added ${short(entry.wallet)}.` });
                  if (r?.status === 200) setEntry({ wallet: "", person: "", founder: "", project: "", note: "", promised: "" });
                }}>Add wallet</button>
              </div>
              {dupMsg ? <p className="warn" data-testid="entry-dup">{dupMsg}</p> : null}

              <h3>CSV uploader</h3>
              <p className="dim">Columns: wallet, person, founder, project, note, promised (headers are case-insensitive; optional columns can be left off). Preview first, then import. <button type="button" className="linkish" data-testid="csv-template" onClick={() => download("collab_template.csv", "wallet,person,founder,project,note,promised\n0x0000000000000000000000000000000000000001,Ada,Founder A,Signal,intro from space,0\n")}>Download template</button></p>
              <label>Paste or upload CSV
                <textarea data-testid="csv-text" rows={5} value={csvText} onChange={(e) => { setCsvText(e.target.value); setPreview(null); }} placeholder={"wallet,person,founder,project,note,promised\n0x…,Ada,Founder A,Signal,,"} />
              </label>
              <label className="file">Upload a .csv<input type="file" accept=".csv,.txt,text/csv,text/plain" data-testid="csv-file" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setCsvText(await f.text()); setPreview(null); } }} /></label>
              <div className="inline-row">
                <button type="button" className="btn" data-testid="csv-preview" disabled={busy || !csvText.trim()} onClick={async () => {
                  setBusy(true);
                  const r = await api<{ rows: PreviewRow[]; okCount: number; invalidCount: number; duplicateCount: number }>("collabs", { session, body: { op: "preview-csv", id: list.id, csv: csvText } });
                  setBusy(false);
                  if (r.status === 200) { setPreview(r.data); setErr(""); } else setErr(r.data.error || "Preview failed.");
                }}>Preview</button>
                <label className="inline"><input type="checkbox" data-testid="csv-replace" checked={replaceDups} onChange={(e) => setReplaceDups(e.target.checked)} /> Replace existing tags on duplicates</label>
                <button type="button" className="btn primary" data-testid="csv-import" disabled={busy || !preview || preview.okCount + (replaceDups ? preview.duplicateCount : 0) === 0} onClick={async () => {
                  const r = await run("import-csv", { id: list.id, csv: csvText, replaceDuplicates: replaceDups });
                  if (r?.status === 200) {
                    const n = (r.data as Snapshot & { imported?: { added: number; replaced: number; skipped: number; invalid: number } }).imported;
                    setNote(n ? `Imported ${n.added} new, replaced ${n.replaced}, skipped ${n.skipped}, ${n.invalid} invalid.` : "Imported.");
                    setPreview(null);
                  }
                }}>Import</button>
              </div>
              {preview ? (
                <div className="tbl-wrap" data-testid="csv-preview-table">
                  <p className="dim">{preview.okCount} new · {preview.duplicateCount} duplicates · {preview.invalidCount} invalid</p>
                  <table className="tbl">
                    <thead><tr><th>Line</th><th>Wallet</th><th>Person</th><th>Founder</th><th>Project</th><th>Note</th><th>Promised</th><th>Status</th></tr></thead>
                    <tbody>
                      {preview.rows.map((r) => (
                        <tr key={r.line} className={r.status === "ok" ? "" : "over"} data-status={r.status}>
                          <td>{r.line}</td>
                          <td className="detail">{r.wallet || "—"}</td>
                          <td>{r.person || "—"}</td>
                          <td>{r.founder || "—"}</td>
                          <td>{r.project || "—"}</td>
                          <td>{r.note || "—"}</td>
                          <td>{r.promised}</td>
                          <td>{r.status === "invalid" ? r.error : r.status === "duplicate" ? `duplicate${r.existing ? ` (now: ${r.existing.person || "—"} / ${r.existing.founder || "—"} / ${r.existing.project || "—"})` : ""}` : "ok"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              <h3>Builder</h3>
              <div className="filters">
                <label>Search<input data-testid="filter-q" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} placeholder="wallet, person, founder, project, note" /></label>
                <label>Project
                  <select data-testid="filter-project" value={filter.project} onChange={(e) => setFilter({ ...filter, project: e.target.value })}>
                    <option value="">All</option>
                    {projects.map((p) => <option key={p}>{p}</option>)}
                  </select>
                </label>
                <label>Founder
                  <select data-testid="filter-founder" value={filter.founder} onChange={(e) => setFilter({ ...filter, founder: e.target.value })}>
                    <option value="">All</option>
                    {founders.map((p) => <option key={p}>{p}</option>)}
                  </select>
                </label>
                <label>Person
                  <select data-testid="filter-person" value={filter.person} onChange={(e) => setFilter({ ...filter, person: e.target.value })}>
                    <option value="">All</option>
                    {people.map((p) => <option key={p}>{p}</option>)}
                  </select>
                </label>
              </div>
              <p className="dim" data-testid="builder-counts">{filtered.length} shown of {list.entries.length} · per project: {counts.length ? counts.map((c) => `${c.project} ${c.count}`).join(" · ") : "none"}</p>
              <div className="inline-row export-row">
                <button type="button" className="btn tiny" data-testid="export-full" onClick={() => void doExport("full")}>Export list CSV</button>
                <button type="button" className="btn tiny" data-testid="export-filtered" onClick={() => void doExport("filtered")}>Export filtered CSV</button>
                <button type="button" className="btn tiny" data-testid="export-commitments" onClick={() => void doExport("commitments")}>Export commitments + pool</button>
              </div>
              <div className="tbl-wrap">
                <table className="tbl" data-testid="collabs-table">
                  <thead><tr><th>Wallet</th><th>Person</th><th>Founder</th><th>Project</th><th>Note</th><th>Promised</th><th></th></tr></thead>
                  <tbody>
                    {filtered.length === 0 ? <tr><td colSpan={7} className="dim">No wallets on this list yet.</td></tr> : filtered.map((e) => {
                      const ed = editing[e.id];
                      const isEd = !!ed;
                      const v = (k: keyof Entry) => (isEd ? (ed[k] as string | number) : e[k]);
                      const set = (k: keyof Entry, val: string) => setEditing({ ...editing, [e.id]: { ...ed, [k]: val } });
                      return (
                        <tr key={e.id} data-testid={`row-${e.id}`}>
                          <td className="detail" title={e.wallet}>{isEd ? <input value={String(v("wallet"))} spellCheck={false} onChange={(ev) => set("wallet", ev.target.value)} /> : short(e.wallet)}</td>
                          <td>{isEd ? <input value={String(v("person") || "")} onChange={(ev) => set("person", ev.target.value)} /> : (e.person || "—")}</td>
                          <td>{isEd ? <input value={String(v("founder") || "")} onChange={(ev) => set("founder", ev.target.value)} /> : (e.founder || "—")}</td>
                          <td>{isEd ? <input value={String(v("project") || "")} onChange={(ev) => set("project", ev.target.value)} /> : (e.project || "—")}</td>
                          <td>{isEd ? <input value={String(v("note") || "")} onChange={(ev) => set("note", ev.target.value)} /> : (e.note || "—")}</td>
                          <td>{isEd ? <input type="number" min={0} value={String(v("promised") ?? 0)} onChange={(ev) => set("promised", ev.target.value)} /> : e.promised}</td>
                          <td className="nowrap">
                            {isEd ? (
                              <>
                                <button type="button" className="btn tiny" data-testid={`row-save-${e.id}`} disabled={busy} onClick={async () => {
                                  const r = await run("edit-entry", { id: list.id, entryId: e.id, ...ed }, { okText: `Updated ${short(e.wallet)}.` });
                                  if (r?.status === 200) setEditing((cur) => { const n = { ...cur }; delete n[e.id]; return n; });
                                }}>Save</button>
                                <button type="button" className="btn tiny" onClick={() => setEditing((cur) => { const n = { ...cur }; delete n[e.id]; return n; })}>Cancel</button>
                              </>
                            ) : (
                              <>
                                <button type="button" className="btn tiny" data-testid={`row-edit-${e.id}`} onClick={() => setEditing({ ...editing, [e.id]: { ...e } })}>Edit</button>
                                <button type="button" className="btn tiny" data-testid={`row-del-${e.id}`} disabled={busy} onClick={() => void run("delete-entry", { id: list.id, entryId: e.id }, { confirmText: `Remove ${short(e.wallet)} from “${list.name}”?`, okText: `Removed ${short(e.wallet)}.` })}>Delete</button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : <p className="dim">Create a list to add wallets.</p>}
        </>
      )}
    </section>
  );
}
