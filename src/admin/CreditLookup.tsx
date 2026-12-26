import { useState } from "react";
import { api, fmtPT, short } from "./adminApi";

type Grant = { id: string; credits: number; reason: string; at: number; claimed: boolean; claimedAt: number | null };
type Received = { credits: number; source: string; at: number };
type Lookup = {
  found: boolean; query: string; message?: string; wallet?: string;
  x?: { xid: string; username: string; linkedAt: number | null } | null;
  coins?: number; pending?: number; grants?: Grant[]; received?: Received[];
};

const srcLabel = (s: string) =>
  s === "purchase" ? "Bought" : s === "claim" ? "Claimed (free credits / your send)" : s === "refund" ? "Refund (run failed)" : s.startsWith("transfer-from:") ? `Transfer from ${short(s.slice(14))}` : s || "—";

/** Coin lookup: type an X handle or wallet, see the player's current coins and your credit sends to them. Read-only. */
export function CreditLookup({ session }: { session: string }) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [res, setRes] = useState<Lookup | null>(null);

  const go = async () => {
    const v = q.trim();
    if (!v) return setErr("Type an X handle or a wallet address.");
    setBusy(true);
    setErr("");
    const r = await api<Lookup>(`credit-lookup?q=${encodeURIComponent(v)}`, { session });
    setBusy(false);
    if (r.status === 200) setRes(r.data);
    else {
      setRes(null);
      setErr(r.data.error || `Lookup failed (HTTP ${r.status}).`);
    }
  };

  return (
    <section className="card" data-testid="admin-credit-lookup">
      <h2>Coin lookup</h2>
      <p className="dim">Type an X handle or a wallet to see the player's coins right now and the credits you sent them. Press Look up again to refresh.</p>
      <div className="xlinks-search">
        <label>X handle or wallet
          <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void go(); }} placeholder="@handle or 0x…" spellCheck={false} autoCapitalize="none" autoCorrect="off" maxLength={64} data-testid="lookup-q" />
        </label>
        <button type="button" className="btn primary" data-testid="lookup-go" disabled={busy} onClick={() => void go()}>{busy ? "…" : "Look up"}</button>
      </div>
      {err ? <p className="err" data-testid="lookup-error">{err}</p> : null}
      {res && !res.found ? <p className="warn" data-testid="lookup-notfound">Not found: {res.message || "nothing matches that handle or wallet."}</p> : null}
      {res && res.found ? (
        <div data-testid="lookup-result">
          <div className="kpis">
            <div className="kpi" data-testid="lookup-coins"><b>{res.coins ?? 0}</b><span>Coins on card now</span><small>spendable balance</small></div>
            <div className="kpi" data-testid="lookup-pending"><b>{res.pending ?? 0}</b><span>Sent, waiting for claim</span><small>{res.pending ? "player taps Claim at the desk" : "nothing waiting"}</small></div>
          </div>
          <p data-testid="lookup-who">
            Wallet <code title={res.wallet}>{res.wallet}</code>
            {" · "}
            {res.x ? <>X <b>@{res.x.username || res.x.xid}</b>{res.x.linkedAt ? <small className="dim"> (linked {fmtPT(res.x.linkedAt)})</small> : null}</> : <span className="dim">no X linked</span>}
          </p>
          <h3>Credits you sent</h3>
          <div className="tbl-wrap">
            <table className="tbl" data-testid="lookup-grants">
              <thead><tr><th>Sent (PT)</th><th>Credits</th><th>Note</th><th>Status</th></tr></thead>
              <tbody>
                {!res.grants?.length ? <tr><td colSpan={4} className="dim">No credit sends to this wallet.</td></tr> : res.grants.map((g) => (
                  <tr key={g.id}>
                    <td className="nowrap">{fmtPT(g.at)}</td>
                    <td>{g.credits}</td>
                    <td>{g.reason || "—"}</td>
                    <td>{g.claimed ? <span>✓ On card{g.claimedAt ? ` ${fmtPT(g.claimedAt)}` : ""}</span> : <span className="err">Waiting for claim</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>Coins received (latest 10)</h3>
          <div className="tbl-wrap">
            <table className="tbl" data-testid="lookup-received">
              <thead><tr><th>When (PT)</th><th>Coins</th><th>From</th></tr></thead>
              <tbody>
                {!res.received?.length ? <tr><td colSpan={3} className="dim">No coins received yet.</td></tr> : res.received.map((r, i) => (
                  <tr key={i}><td className="nowrap">{r.at ? fmtPT(r.at) : "—"}</td><td>+{r.credits}</td><td>{srcLabel(r.source)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
