import { useCallback, useEffect, useState } from "react";
import { api, fmtPT, short } from "./adminApi";

type Tx = { at: number; coins: number; cents: number; asset: string; tx: string; link: string };
type Row = {
  no: number; at: number; wallet: string; x: string; aliens: number;
  freeCredits: { granted: number; usedForPass: number };
  bought: { coins: number; cents: number; beforePass: number; txs: Tx[] };
  coinsToPass: number; coinsToPassCents: number; runs: number; continues: number;
  tickets: { skill: number | null; streak: number | null; exact: boolean };
  games: string[]; firstRunAt: number | null; firstRunToPassMs: number | null; flags: string[];
  ticketRuns: { at: number; game: string; score: number | null; skill: number | null; line: number | null; kind: "skill" | "streak" }[];
};
type Player = { wallet: string; x: string; tickets24h: number; lines: Record<string, number> };
type Report = { passes: Row[]; baseLines: Record<string, number>; ladderPct: number; pityPlays?: number; players: Player[]; playWon?: { won: number | null; cap: number; remaining?: number | null; reserved?: number; reservedSent?: number | null; reservedTracked?: boolean } };
const GAME_NAME: Record<string, string> = { stack: "Stack", pilot: "Pilot", orbit: "Orbit", beam: "Beam", flip: "Flip" };
const gname = (g: string) => GAME_NAME[g] || g;

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;
const dur = (ms: number | null) => {
  if (ms == null) return "–";
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/** Mint Passes: one row per granted pass. Loads only inside the signed-in dashboard; the server re-checks the admin session. */
export function MintPasses({ session }: { session: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [rep, setRep] = useState<Report | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    const r = await api<Report>("pass-report", { session });
    setBusy(false);
    if (r.status === 200) { setRows(r.data.passes || []); setRep(r.data); setMsg(""); } else setMsg(r.data.error || `Could not load Mint Passes (HTTP ${r.status}).`);
  }, [session]);
  useEffect(() => { void load(); }, [load]);
  return (
    <section className="card" data-testid="admin-passes">
      <h2>Mint Passes</h2>
      <p className="dim">One row per pass. Coins are valued at $0.25. Tickets: skill = the run beat the line; streak = every {rep?.pityPlays ?? 5} paid plays (start or Continue) without a ticket. Older passes are inferred from the ledger (marked ~).</p>
      <button type="button" className="btn tiny" data-testid="passes-reload" disabled={busy} onClick={() => void load()}>{busy ? "Loading…" : "Reload"}</button>
      {msg ? <p className="warn">{msg}</p> : null}
      {rep?.playWon ? (
        <div data-testid="passes-play-cap">
          <p><b>Won by play: {rep.playWon.won == null ? "–" : rep.playWon.won.toLocaleString()} / {rep.playWon.cap.toLocaleString()}</b>{" · "}<b data-testid="passes-play-remaining">Remaining: {rep.playWon.remaining == null ? "–" : rep.playWon.remaining.toLocaleString()}</b> <span className="dim">(at the cap, tickets stay saved and players see a "new feature unlocking" line; no numbers shown to players)</span></p>
        </div>
      ) : null}
      <SendPasses session={session} onSent={() => void load()} />
      <div className="tbl-wrap">
        <table className="tbl" data-testid="passes-table">
          <thead>
            <tr>
              <th>Pass</th><th>Granted</th><th>X / wallet</th><th>Aliens</th><th>Free credits used</th><th>Bought / spent</th>
              <th>Coins to pass</th><th>Runs + Continues</th><th>Tickets skill / streak</th><th>Games</th><th>First run → pass</th><th>Flags</th>
            </tr>
          </thead>
          <tbody>
            {(rows || []).map((r) => (
              <tr key={r.no} data-testid={`pass-row-${r.no}`}>
                <td>#{String(r.no).padStart(4, "0")}</td>
                <td>{fmtPT(r.at)}</td>
                <td>{r.x ? `@${r.x}` : "–"}<br /><span className="dim" title={r.wallet}>{short(r.wallet)}</span></td>
                <td>{r.aliens}</td>
                <td>{r.freeCredits.usedForPass} <span className="dim">of {r.freeCredits.granted}</span></td>
                <td>
                  {r.bought.coins} coins · {usd(r.bought.cents)}
                  {r.bought.cents && r.bought.beforePass !== r.bought.cents ? <><br /><span className="dim">{usd(r.bought.beforePass)} before the pass</span></> : null}
                  {r.bought.txs.map((t) => (
                    <div key={t.tx} className="dim">
                      {t.link ? <a href={t.link} target="_blank" rel="noreferrer">{t.tx.slice(0, 10)}…</a> : `${t.tx.slice(0, 10)}…`} {t.coins}c · {usd(t.cents)} · {fmtPT(t.at)}
                    </div>
                  ))}
                </td>
                <td>{r.coinsToPass} <span className="dim">({usd(r.coinsToPassCents)})</span></td>
                <td>{r.runs} + {r.continues}</td>
                <td>{r.tickets.skill == null ? "–" : `${r.tickets.exact ? "" : "~"}${r.tickets.skill} / ${r.tickets.streak}`}</td>
                <td>{r.games.join(", ") || "–"}</td>
                <td>{dur(r.firstRunToPassMs)}</td>
                <td>{r.flags.length ? r.flags.map((f) => <div key={f} className="warn">{f}</div>) : <span className="dim">none</span>}</td>
              </tr>
            ))}
            {rows && !rows.length ? <tr><td colSpan={12} className="dim">No Mint Passes yet.</td></tr> : null}
          </tbody>
        </table>
      </div>
      {rep ? <ScoreToWin rep={rep} /> : null}
    </section>
  );
}

/** Score to win: base lines (from the server rules), every player's line right now, and the run behind each pass ticket. */
function ScoreToWin({ rep }: { rep: Report }) {
  const games = Object.keys(rep.baseLines);
  return (
    <div data-testid="score-to-win">
      <h2>Score to win</h2>
      <p className="dim">A run earns a ticket when its whole-run skill reaches the line (or on the {rep.pityPlays ?? 5}-paid-play streak). Each ticket in the last 24 h raises every line by {rep.ladderPct}%.</p>
      <h3>Base ticket line</h3>
      <div className="tbl-wrap">
        <table className="tbl" data-testid="base-lines">
          <thead><tr>{games.map((g) => <th key={g}>{gname(g)}</th>)}</tr></thead>
          <tbody><tr>{games.map((g) => <td key={g}>{rep.baseLines[g]}</td>)}</tr></tbody>
        </table>
      </div>
      <h3>Each player's line right now</h3>
      <div className="tbl-wrap">
        <table className="tbl" data-testid="player-lines">
          <thead><tr><th>Player</th><th>Tickets (24 h)</th>{games.map((g) => <th key={g}>{gname(g)}</th>)}</tr></thead>
          <tbody>
            {rep.players.map((p) => (
              <tr key={p.wallet}>
                <td>{p.x ? `@${p.x}` : short(p.wallet)}</td>
                <td>{p.tickets24h}</td>
                {games.map((g) => <td key={g}>{p.lines[g]}</td>)}
              </tr>
            ))}
            {!rep.players.length ? <tr><td colSpan={games.length + 2} className="dim">No players yet.</td></tr> : null}
          </tbody>
        </table>
      </div>
      <h3>Runs that earned each pass</h3>
      {rep.passes.map((p) => (
        <div key={p.no} className="tbl-wrap" data-testid={`pass-tickets-${p.no}`}>
          <p><b>#{String(p.no).padStart(4, "0")}</b> {p.x ? `@${p.x}` : short(p.wallet)}</p>
          <table className="tbl">
            <thead><tr><th>Ticket</th><th>Time</th><th>Game</th><th>Score</th><th>Line it beat</th><th>How</th></tr></thead>
            <tbody>
              {p.ticketRuns.map((t, i) => (
                <tr key={t.at}>
                  <td>{i + 1}</td>
                  <td>{fmtPT(t.at)}</td>
                  <td>{gname(t.game)}</td>
                  <td>{t.score ?? "–"}</td>
                  <td>{t.kind === "skill" ? `${t.skill != null ? `${t.skill} ≥ ` : ""}${t.line ?? "–"}` : <span className="dim">– (line {t.line ?? "–"})</span>}</td>
                  <td>{t.kind}</td>
                </tr>
              ))}
              {!p.ticketRuns.length ? <tr><td colSpan={6} className="dim">No ticket detail kept for this pass.</td></tr> : null}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

type Send = { id: string; wallet: string; qty: number; requested: number; note: string; actor: string; at: number; nos: number[] };
type Sends = { sends: Send[]; sent: number | null; cap: number; remaining: number | null };
const isAddr = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a);
const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Send reserved Mint Passes (activations / collabs): same admin session + audit as credit top-ups; the server re-checks everything. */
function SendPasses({ session, onSent }: { session: string; onSent: () => void }) {
  const [d, setD] = useState<Sends | null>(null);
  const [f, setF] = useState({ wallet: "", qty: 1, note: "" });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    const r = await api<Sends>("pass-sends", { session });
    if (r.status === 200) setD(r.data); else setMsg(r.data.error || `Could not load sends (HTTP ${r.status}).`);
  }, [session]);
  useEffect(() => { void load(); }, [load]);
  const remaining = d?.remaining ?? 0;
  const err = !isAddr(f.wallet) ? "Enter a valid 0x wallet address." : !Number.isInteger(f.qty) || f.qty < 1 ? "Quantity must be at least 1." : f.qty > remaining ? `Only ${remaining} reserved passes left.` : "";
  const send = async () => {
    if (!confirming) return;
    setBusy(true);
    const r = await api<{ send: Send; error?: string }>("pass-send", { session, body: { ...f, requestId: confirming } });
    setBusy(false);
    setConfirming(null);
    if (r.status === 200) {
      const s = r.data.send;
      setMsg(`Sent ${s.qty} Mint Pass${s.qty === 1 ? "" : "es"} to ${short(s.wallet)}: #${s.nos.join(", #")}`);
      setF({ wallet: "", qty: 1, note: "" });
      onSent();
    } else setMsg(String(r.data.error || `Send failed (HTTP ${r.status}).`));
    void load();
  };
  return (
    <div className="card" data-testid="passes-send">
      <h3>Send Mint Pass (reserved: activations / collabs)</h3>
      <p data-testid="passes-reserved"><b>Reserved sent: {d?.sent == null ? "–" : d.sent.toLocaleString()} / {(d?.cap ?? 333).toLocaleString()}</b>{" · "}<b>Remaining: {d?.remaining == null ? "–" : d.remaining.toLocaleString()}</b> <span className="dim">(separate from the 3,000 play cap; skips the per-wallet cap; logged with your wallet)</span></p>
      <label>Wallet<input value={f.wallet} onChange={(e) => { setF({ ...f, wallet: e.target.value.trim() }); setConfirming(null); }} placeholder="0x…" spellCheck={false} data-testid="send-wallet" /></label>
      <label>Quantity<input type="number" min={1} max={Math.max(1, remaining)} value={f.qty} onChange={(e) => { setF({ ...f, qty: Math.floor(Number(e.target.value)) }); setConfirming(null); }} data-testid="send-qty" /></label>
      <label>Note (optional)<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. activation or collab name" maxLength={200} data-testid="send-note" /></label>
      {f.wallet && err ? <p className="warn" data-testid="send-error">{err}</p> : null}
      {!confirming ? (
        <button type="button" className="btn primary" data-testid="send-review" disabled={!!err || busy || !d} onClick={() => { setMsg(""); setConfirming(rid()); }}>Send Mint Pass…</button>
      ) : (
        <div className="confirm" data-testid="send-confirm">
          <p><b>Send {f.qty} Mint Pass{f.qty === 1 ? "" : "es"} to {f.wallet}?</b>{f.note.trim() ? ` Note: ${f.note.trim()}.` : ""} This cannot be undone.</p>
          <button type="button" className="btn primary" data-testid="send-confirm-yes" disabled={busy} onClick={() => void send()}>{busy ? "Sending…" : "Yes, send"}</button>{" "}
          <button type="button" className="btn" data-testid="send-confirm-no" disabled={busy} onClick={() => setConfirming(null)}>Cancel</button>
        </div>
      )}
      {msg ? <p className="dim" data-testid="send-msg">{msg}</p> : null}
      <div className="tbl-wrap">
        <table className="tbl" data-testid="send-table">
          <thead><tr><th>Sent (PT)</th><th>Wallet</th><th>Qty</th><th>Pass numbers</th><th>Note</th><th>By</th></tr></thead>
          <tbody>
            {(d?.sends || []).map((s) => (
              <tr key={s.id}><td>{fmtPT(s.at)}</td><td title={s.wallet}>{short(s.wallet)}</td><td>{s.qty}{s.requested !== s.qty ? ` of ${s.requested}` : ""}</td><td>{s.nos.map((n) => `#${n}`).join(", ")}</td><td>{s.note || "–"}</td><td title={s.actor}>{short(s.actor)}</td></tr>
            ))}
            {d && !d.sends.length ? <tr><td colSpan={6} className="dim">No reserved passes sent yet.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
