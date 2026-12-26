import { useCallback, useEffect, useState } from "react";
import { CollabLists } from "./CollabLists";
import { XLinks } from "./XLinks";
import { CreditLookup } from "./CreditLookup";
import { MintPasses } from "./MintPasses";
import { GiftCredits } from "./GiftCredits";
import { api, fmtPT, short } from "./adminApi";

/* Owner dashboard. Loaded (lazy chunk) only after the server accepted the admin wallet's signed login; every call it
   makes is re-checked on the server against the HttpOnly session cookie. */

type ListRow = {
  name: string; label: string; kind: string; enabled: boolean; ready: boolean; source?: string; perAddress?: number | null;
  addresses: number; total?: number; cap?: number; claimedAddresses: number; claimedCredits: number; remaining?: number; grants?: number;
};
type AuditRow = { at: number; iso: string; actor: string; action: string; detail: Record<string, unknown> };
type TransferRow = { id: string; from: string; to: string; credits: number; at: number; issuedAt?: number; source?: string };

type Stats = {
  computedAt: number;
  revenue: { usd: number; credits: number; payments: number; firstAt: number | null; lastAt: number | null; unpricedPayments: number; byAsset: { id: string; label: string; chain: string; symbol: string; payments: number; credits: number; usd: number; native: number | null; nativeRows: number }[] };
  profit: { available: boolean; why: string };
  credits: { coinsBought: number; freeClaimed: number; freeByKind: { holders: number; collab: number; topups: number; gifts?: number }; topupsIssued: { count: number; credits: number }; refunds: number; spentOnPlays: number; spentOnContinues: number; paidRuns: number; continues: number; transferred: number; wallets: number };
  tickets: { allTime: number; banked: number; counted: number; countedSince: number };
  passes: { granted: number; holders: number; latestNo: number };
  daily: { day: string; usd: number; payments: number; coinsBought: number; freeCredits: number; creditsSpent: number; plays: number; tickets: number | null; ticketsPartial?: boolean; passes: number }[];
};
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (n: number) => n.toLocaleString("en-US");
const passNo = (n: number) => (n > 0 ? `#${String(n).padStart(4, "0")}` : "none yet");

function StatsPanel({ session }: { session: string }) {
  const [s, setS] = useState<Stats | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (fresh = false) => {
    setBusy(true);
    const r = await api<Stats>(`stats${fresh ? "?fresh=1" : ""}`, { session });
    setBusy(false);
    if (r.status === 200) { setS(r.data); setErr(""); } else setErr(r.data.error || `Stats failed (HTTP ${r.status}).`);
  }, [session]);
  useEffect(() => { void load(); }, [load]);
  if (!s) return <section className="card stats" data-testid="admin-stats"><h2>Stats</h2><p className="dim">{err || "Loading…"}</p></section>;
  const today = s.daily[s.daily.length - 1];
  const week = s.daily.reduce((t, d) => ({ usd: t.usd + d.usd, coins: t.coins + d.coinsBought, free: t.free + d.freeCredits, plays: t.plays + d.plays, passes: t.passes + d.passes, tickets: d.tickets == null || t.tickets == null ? null : t.tickets + d.tickets }), { usd: 0, coins: 0, free: 0, plays: 0, passes: 0, tickets: 0 as number | null });
  const nativeSince = s.revenue.byAsset.some((a) => a.payments > a.nativeRows);
  return (
    <section className="card stats" data-testid="admin-stats">
      <div className="stats-head">
        <h2>Stats</h2>
        <span className="dim">as of {fmtPT(s.computedAt)}</span>
        <button type="button" className="btn tiny" disabled={busy} onClick={() => void load(true)}>{busy ? "…" : "Refresh"}</button>
      </div>
      <div className="kpis">
        <div className="kpi" data-testid="kpi-revenue"><b>{usd(s.revenue.usd)}</b><span>Revenue (all time)</span><small>{num(s.revenue.payments)} verified payments · {num(s.revenue.credits)} coins at the locked quote ($0.25 each)</small></div>
        <div className="kpi" data-testid="kpi-profit"><b>n/a</b><span>Profit</span><small>{s.profit.why}</small></div>
        <div className="kpi" data-testid="kpi-coins"><b>{num(s.credits.coinsBought)}</b><span>Coins bought</span><small>{num(s.credits.wallets)} wallets have any credit activity</small></div>
        <div className="kpi" data-testid="kpi-free"><b>{num(s.credits.freeClaimed)}</b><span>Free credits claimed</span><small>holders {num(s.credits.freeByKind.holders)} · collab {num(s.credits.freeByKind.collab)} · top-ups {num(s.credits.freeByKind.topups)} (issued {num(s.credits.topupsIssued.credits)} in {num(s.credits.topupsIssued.count)}) · gifts {num(s.credits.freeByKind.gifts || 0)}</small></div>
        <div className="kpi" data-testid="kpi-spent"><b>{num(s.credits.spentOnPlays + s.credits.spentOnContinues)}</b><span>Credits spent</span><small>{num(s.credits.paidRuns)} paid runs · {num(s.credits.continues)} continues · {num(s.credits.refunds)} refunded</small></div>
        <div className="kpi" data-testid="kpi-tickets"><b>{num(s.tickets.allTime)}</b><span>Tickets won (all time)</span><small>{num(s.tickets.banked)} banked now · daily counts since {fmtPT(s.tickets.countedSince)}</small></div>
        <div className="kpi" data-testid="kpi-passes"><b>{num(s.passes.granted)}</b><span>Mint Passes granted</span><small>latest {passNo(s.passes.latestNo)} · {num(s.passes.holders)} wallets</small></div>
      </div>
      <div className="tbl-wrap">
        <table className="tbl" data-testid="stats-assets">
          <thead><tr><th>Paid with</th><th>Payments</th><th>Coins</th><th>USD</th><th>Native received</th></tr></thead>
          <tbody>
            {s.revenue.byAsset.map((a) => (
              <tr key={a.id}><td>{a.symbol} · {a.chain}</td><td>{num(a.payments)}</td><td>{num(a.credits)}</td><td>{usd(a.usd)}</td><td>{a.native == null ? (a.payments ? "not recorded" : "—") : `${a.native.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${a.symbol}${a.nativeRows < a.payments ? ` (${a.nativeRows} of ${a.payments} payments)` : ""}`}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      {nativeSince ? <p className="dim">Native amounts are stored per payment from this release on; older payments show USD only.</p> : null}
      {s.revenue.unpricedPayments ? <p className="warn">{s.revenue.unpricedPayments} payment lock row(s) have no matching credit, so they are not counted in revenue.</p> : null}
      <div className="tbl-wrap">
        <table className="tbl" data-testid="stats-daily">
          <thead><tr><th>Day (PT)</th><th>Revenue</th><th>Payments</th><th>Coins bought</th><th>Free claimed</th><th>Paid runs</th><th>Credits spent</th><th>Tickets</th><th>Passes</th></tr></thead>
          <tbody>
            {[...s.daily].reverse().map((d) => (
              <tr key={d.day} className={d === today ? "today" : ""}><td>{d.day}{d === today ? " (today)" : ""}</td><td>{usd(d.usd)}</td><td>{num(d.payments)}</td><td>{num(d.coinsBought)}</td><td>{num(d.freeCredits)}</td><td>{num(d.plays)}</td><td>{num(d.creditsSpent)}</td><td>{d.tickets == null ? "n/a" : d.ticketsPartial ? `${num(d.tickets)} (from ${new Date(s.tickets.countedSince).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" })})` : num(d.tickets)}</td><td>{num(d.passes)}</td></tr>
            ))}
            <tr className="total"><td>Last 7 days</td><td>{usd(week.usd)}</td><td></td><td>{num(week.coins)}</td><td>{num(week.free)}</td><td>{num(week.plays)}</td><td></td><td>{week.tickets == null ? "partial" : num(week.tickets)}</td><td>{num(week.passes)}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="dim">Tickets per day are counted from {fmtPT(s.tickets.countedSince)} on (n/a before). Everything else is computed from stored payment, ledger, claim and pass records.</p>
    </section>
  );
}

export default function Dashboard({ session }: { session: string }) {
  const [lists, setLists] = useState<ListRow[]>([]);
  const [auditRows, setAudit] = useState<AuditRow[]>([]);
  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [snap, setSnap] = useState<Record<string, unknown> | null>(null);
  const [note, setNote] = useState("");
  const [tab, setTab] = useState<"overview" | "passes" | "gift">("overview");
  const reload = useCallback(async () => {
    const [l, a, s, tr] = await Promise.all([
      api<{ lists: ListRow[] }>("lists", { session }),
      api<{ entries: AuditRow[] }>("audit?limit=200", { session }),
      api("snapshot", { session }),
      api<{ transfers: TransferRow[] }>("transfers?limit=200", { session }),
    ]);
    if (l.status === 200) setLists(l.data.lists);
    if (a.status === 200) setAudit(a.data.entries);
    if (s.status === 200) setSnap(s.data);
    if (tr.status === 200) setTransfers(tr.data.transfers || []);
  }, [session]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const done = (msg: string) => {
    setNote(msg);
    void reload();
  };

  const tabs = (
    <nav className="admin-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === "overview"} className={`btn tiny${tab === "overview" ? " primary" : ""}`} data-testid="tab-overview" onClick={() => setTab("overview")}>Overview</button>
      <button type="button" role="tab" aria-selected={tab === "passes"} className={`btn tiny${tab === "passes" ? " primary" : ""}`} data-testid="tab-passes" onClick={() => setTab("passes")}>Mint Passes</button>
      <button type="button" role="tab" aria-selected={tab === "gift"} className={`btn tiny${tab === "gift" ? " primary" : ""}`} data-testid="tab-gift" onClick={() => setTab("gift")}>Gift credits</button>
    </nav>
  );
  if (tab === "passes") return (<>{tabs}<MintPasses session={session} /></>);
  if (tab === "gift") return (<>{tabs}<GiftCredits session={session} /></>);
  return (
    <>
      {tabs}
      {note ? <p className="note" data-testid="admin-note">{note}</p> : null}
      <StatsPanel session={session} />
      <CollabLists session={session} />
      <CreditLookup session={session} />
      <XLinks session={session} onDone={done} />
      <section className="card">
        <h2>Claim lists</h2>
        <div className="tbl-wrap">
          <table className="tbl" data-testid="admin-lists">
            <thead>
              <tr><th>List</th><th>On</th><th>Addresses</th><th>Credits / cap</th><th>Claimed</th><th>Remaining</th></tr>
            </thead>
            <tbody>
              {lists.map((l) => (
                <tr key={l.name} data-list={l.name}>
                  <td><b>{l.label}</b><br /><small className="dim">{l.name}{l.source ? ` · ${l.source}` : ""}{l.kind === "holders" && !l.ready ? " · snapshot coming soon" : ""}</small></td>
                  <td>
                    {l.kind === "grants" ? "—" : (
                      <label className="sw">
                        <input type="checkbox" checked={l.enabled} data-testid={`toggle-${l.name}`} onChange={async (e) => {
                          const r = await api("toggle", { session, body: { name: l.name, enabled: e.target.checked } });
                          done(r.status === 200 ? `${l.label} turned ${e.target.checked ? "on" : "off"}` : String(r.data.error));
                        }} />
                        <span>{l.enabled ? "on" : "off"}</span>
                      </label>
                    )}
                  </td>
                  <td>{l.addresses.toLocaleString("en-US")}{l.kind === "grants" ? ` (${l.grants} grants)` : ""}</td>
                  <td>{l.kind === "grants" ? "—" : `${(l.total ?? 0).toLocaleString("en-US")} / ${(l.cap ?? 0).toLocaleString("en-US")}`}</td>
                  <td>{l.claimedCredits.toLocaleString("en-US")} cr · {l.claimedAddresses} addr</td>
                  <td>{l.remaining === undefined ? "—" : l.remaining.toLocaleString("en-US")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="grid2">
        <NewList session={session} onDone={done} />
        <TopUp session={session} onDone={done} />
      </div>
      <Snapshot session={session} snap={snap} onDone={done} />
      <section className="card">
        <h2>Credit transfers</h2>
        <p className="dim">Leftover credits moved after a wallet hit the Mint Pass cap. Credits move on the arcade ledger; nothing is sent on-chain.</p>
        <div className="tbl-wrap">
          <table className="tbl" data-testid="admin-transfers">
            <thead><tr><th>When</th><th>From</th><th>To</th><th>Credits</th><th>How</th></tr></thead>
            <tbody>
              {transfers.length ? transfers.map((r) => (
                <tr key={r.id} data-transfer={r.id}>
                  <td className="nowrap">{fmtPT(r.at)}</td>
                  <td title={r.from}>{short(r.from)}</td>
                  <td title={r.to}>{short(r.to)}</td>
                  <td>{r.credits}</td>
                  <td>{r.source || "—"}</td>
                </tr>
              )) : (
                <tr><td colSpan={5} className="dim">No transfers yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <section className="card">
        <h2>Audit log</h2>
        <div className="tbl-wrap">
          <table className="tbl" data-testid="admin-audit">
            <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
            <tbody>
              {auditRows.map((r, i) => (
                <tr key={i}>
                  <td className="nowrap">{fmtPT(r.at)}</td>
                  <td title={r.actor}>{short(r.actor)}</td>
                  <td>{r.action}</td>
                  <td className="detail">{Object.entries(r.detail || {}).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`).join(" · ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function NewList({ session, onDone }: { session: string; onDone: (m: string) => void }) {
  const [f, setF] = useState({ name: "", label: "", perAddress: 5, cap: 250, enabled: true, csv: "" });
  const [msg, setMsg] = useState("");
  return (
    <section className="card">
      <h2>Collab / activation list</h2>
      <p className="dim">One address per line, optional credits after a comma (else credits per address). Same name replaces the list.</p>
      <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="xyz-collab" data-testid="list-name" /></label>
      <label>Label on the desk<input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="XYZ collab" /></label>
      <div className="row2">
        <label>Credits per address<input type="number" min={1} value={f.perAddress} onChange={(e) => setF({ ...f, perAddress: Number(e.target.value) })} data-testid="list-per" /></label>
        <label>Cap (total credits)<input type="number" min={1} value={f.cap} onChange={(e) => setF({ ...f, cap: Number(e.target.value) })} data-testid="list-cap" /></label>
      </div>
      <label className="inline"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> On</label>
      <label>CSV<textarea rows={5} value={f.csv} onChange={(e) => setF({ ...f, csv: e.target.value })} placeholder={"0xabc…,5\n0xdef…"} data-testid="list-csv" /></label>
      <label className="file">Or upload a .csv / .txt<input type="file" accept=".csv,.txt,text/csv,text/plain" onChange={async (e) => { const file = e.target.files?.[0]; if (file) setF({ ...f, csv: await file.text() }); }} /></label>
      <button type="button" className="btn primary" data-testid="list-save" onClick={async () => {
        const r = await api<{ addresses: number; total: number; cap: number; rejectedCount: number; duplicates: number }>("list", { session, body: f });
        const m = r.status === 200 ? `Saved ${f.name}: ${r.data.addresses} addresses, ${r.data.total} credits, cap ${r.data.cap}${r.data.rejectedCount ? `, ${r.data.rejectedCount} lines rejected` : ""}${r.data.duplicates ? `, ${r.data.duplicates} duplicates merged` : ""}` : String(r.data.error);
        setMsg(m);
        if (r.status === 200) onDone(m);
      }}>Save list</button>
      {msg ? <p className="dim">{msg}</p> : null}
    </section>
  );
}

function TopUp({ session, onDone }: { session: string; onDone: (m: string) => void }) {
  const [f, setF] = useState({ address: "", credits: 1, reason: "" });
  const [msg, setMsg] = useState("");
  return (
    <section className="card">
      <h2>Add credits to one address</h2>
      <p className="dim">Off-chain. The wallet claims it at the desk ("Owner grant"). Logged with your wallet.</p>
      <label>Address<input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value.trim() })} placeholder="0x…" spellCheck={false} data-testid="topup-address" /></label>
      <label>Credits<input type="number" min={1} value={f.credits} onChange={(e) => setF({ ...f, credits: Number(e.target.value) })} data-testid="topup-credits" /></label>
      <label>Reason (required)<input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="e.g. Space giveaway winner" data-testid="topup-reason" /></label>
      <button type="button" className="btn primary" data-testid="topup-save" disabled={!f.reason.trim()} onClick={async () => {
        const r = await api("topup", { session, body: f });
        const m = r.status === 200 ? `Granted ${f.credits} credit${f.credits === 1 ? "" : "s"} to ${short(f.address)}` : String(r.data.error);
        setMsg(m);
        if (r.status === 200) onDone(m);
      }}>Add credits</button>
      {msg ? <p className="dim">{msg}</p> : null}
    </section>
  );
}

function Snapshot({ session, snap, onDone }: { session: string; snap: Record<string, unknown> | null; onDone: (m: string) => void }) {
  const [msg, setMsg] = useState("");
  const claimed = (snap?.claimed as { credits: number; addresses: number } | undefined) || { credits: 0, addresses: 0 };
  return (
    <section className="card">
      <h2>Holder snapshot</h2>
      {!snap ? <p className="dim">Loading…</p> : snap.ready ? (
        <p data-testid="snap-status">Block {Number(snap.block).toLocaleString("en-US")} · {Number(snap.holders).toLocaleString("en-US")} wallets · {Number(snap.totalAliens).toLocaleString("en-US")} Aliens · source {String(snap.source)}{snap.partial ? " · PARTIAL" : ""} · claimed {claimed.credits} credits by {claimed.addresses} addresses</p>
      ) : (
        <p data-testid="snap-status">Holder credits: snapshot coming soon. Nothing is claimable until a snapshot is uploaded.</p>
      )}
      <p className="dim">Upload the JSON from <code>node scripts/holder-snapshot.mjs --block &lt;n&gt; --out snap.json</code> (address → Aliens held). Replaces the current snapshot; past claims stay claimed.</p>
      <label className="file">Upload snapshot JSON<input type="file" accept=".json,application/json" data-testid="snap-file" onChange={async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (!confirm(`Upload ${file.name} as the holder snapshot?`)) return;
        const r = await api<{ block: number; holders: number; totalAliens: number }>("snapshot", { session, body: { snapshot: await file.text() } });
        const m = r.status === 200 ? `Snapshot block ${r.data.block}: ${r.data.holders} wallets, ${r.data.totalAliens} Aliens` : String(r.data.error);
        setMsg(m);
        if (r.status === 200) onDone(m);
      }} /></label>
      {msg ? <p className="dim">{msg}</p> : null}
    </section>
  );
}
