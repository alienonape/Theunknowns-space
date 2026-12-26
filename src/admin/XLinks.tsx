import { useCallback, useEffect, useState } from "react";

type XLinkRow = { xid: string; wallet: string; username: string; at: number; moves?: number; coins?: number | null; pending?: number | null };

const short = (a: string) => (a && a.startsWith("0x") ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
const fmtPT = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) + " PT";

async function api<T = Record<string, unknown>>(path: string, opts: { method?: string; body?: unknown; session?: string } = {}) {
  const res = await fetch(`/api/admin/${path}`, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { status: res.status, data };
}

/** Release X tool. Lives in the same admin surface so it is available on the protected admin URL.
 *  Compatible with the current xbinds/xrelease APIs; optional search `q` and `moves` are used when present. */
export function XLinks({ session, onDone }: { session: string; onDone: (m: string) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<XLinkRow[] | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState("");

  const load = useCallback(async (query = q) => {
    setBusy(true);
    const path = query.trim() ? `xbinds?q=${encodeURIComponent(query.trim())}` : "xbinds";
    const r = await api<{ x: XLinkRow[] }>(path, { session });
    setBusy(false);
    if (r.status === 200) {
      setRows(r.data.x || []);
      setMsg("");
    } else setMsg(r.data.error || `Could not load X links (HTTP ${r.status}).`);
  }, [session, q]);

  useEffect(() => { void load(""); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const release = async (row: XLinkRow) => {
    setBusy(true);
    const r = await api<{ ok: boolean; releasedFrom: string; username: string }>("xrelease", { session, body: { xid: row.xid, username: row.username } });
    setBusy(false);
    setConfirmId("");
    const m = r.status === 200 ? `Released @${r.data.username || row.username} from ${short(r.data.releasedFrom || row.wallet)}. Tickets and credits stay on that wallet.` : String(r.data.error || "Release failed.");
    setMsg(m);
    if (r.status === 200) {
      onDone(m);
      void load(q);
    }
  };

  return (
    <section className="card" data-testid="admin-xlinks">
      <h2>X links</h2>
      <p className="dim">Player X accounts linked to wallets. Release frees the X so the player can connect it to another wallet. Tickets and credits stay on the old wallet. Coins are live when the list loads; press Search to refresh.</p>
      <div className="xlinks-search">
        <label>Search by X handle or wallet
          <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void load(q); }} placeholder="@handle or 0x…" spellCheck={false} data-testid="xlinks-q" />
        </label>
        <button type="button" className="btn" data-testid="xlinks-search" disabled={busy} onClick={() => void load(q)}>{busy ? "…" : "Search"}</button>
      </div>
      <div className="tbl-wrap">
        <table className="tbl" data-testid="xlinks-table">
          <thead>
            <tr><th>X handle</th><th>Wallet</th><th>Linked</th><th>Moves</th><th>Coins</th><th></th></tr>
          </thead>
          <tbody>
            {rows == null ? (
              <tr><td colSpan={6} className="dim">Loading…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={6} className="dim">{q.trim() ? "No X link matches that search." : "No X links yet."}</td></tr>
            ) : rows.map((r) => (
              <tr key={r.xid} data-xid={r.xid} data-testid={`xlink-${r.xid}`}>
                <td>@{r.username || "—"}<br /><small className="dim">{r.xid}</small></td>
                <td title={r.wallet}>{short(r.wallet)}</td>
                <td className="nowrap">{r.at ? fmtPT(r.at) : "—"}</td>
                <td>{r.moves ?? "—"}</td>
                <td data-testid={`xlink-coins-${r.xid}`}>{r.coins == null ? "—" : r.coins}{r.pending ? <><br /><small className="dim">+{r.pending} to claim</small></> : null}</td>
                <td>
                  {confirmId === r.xid ? (
                    <div className="xlinks-confirm" data-testid="xlinks-confirm">
                      <p>Release @{r.username || r.xid} from {short(r.wallet)}? They can then link this X to another wallet. Tickets and credits stay on {short(r.wallet)}.</p>
                      <button type="button" className="btn primary" data-testid="xlinks-confirm-yes" disabled={busy} onClick={() => void release(r)}>Release X</button>
                      <button type="button" className="btn tiny" data-testid="xlinks-confirm-no" disabled={busy} onClick={() => setConfirmId("")}>Cancel</button>
                    </div>
                  ) : (
                    <button type="button" className="btn tiny" data-testid={`xlinks-release-${r.xid}`} disabled={busy} onClick={() => setConfirmId(r.xid)}>Release X</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {msg ? <p className="dim" data-testid="xlinks-msg">{msg}</p> : null}
    </section>
  );
}
