import { useCallback, useEffect, useRef, useState } from "react";
import { keccak_256 } from "@noble/hashes/sha3";
import { api, fmtPT, short } from "./adminApi";
import { GIFT_DEFAULT, GIFT_DEFAULT_NOTE, GIFT_MAX, GIFT_QUICK } from "../../shared/gift-config.mjs";

type Gift = { id: string; wallet: string; credits: number; note: string; actor: string; at: number; reversed: { at: number; actor: string } | null };
type WalletInfo = { wallet: string; checksummed: string; balance: number; gifts: Gift[]; x: string | null; giftedTotal: number };

const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
function checksum(lower40: string) {
  const hash = Array.from(keccak_256(new TextEncoder().encode(lower40)), (b) => b.toString(16).padStart(2, "0")).join("");
  let out = "0x";
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower40[i].toUpperCase() : lower40[i];
  return out;
}
/** "" when fine, else the problem. Mixed-case input must match its EIP-55 checksum (the server checks again). */
export function walletProblem(a: string) {
  if (!a) return "Paste the winner's wallet address.";
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return "That is not a wallet address (0x + 40 hex characters).";
  const b = a.slice(2);
  if (b !== b.toLowerCase() && b !== b.toUpperCase() && checksum(b.toLowerCase()) !== a) return "Checksum does not match: one character is probably wrong. Copy the address again.";
  if (/^0x0{40}$/i.test(a)) return "That is the zero address.";
  return "";
}

/** Gift credits: put coins straight on any wallet's card (no claim step). Server re-checks the admin session on every call. */
export function GiftCredits({ session }: { session: string }) {
  const [wallet, setWallet] = useState("");
  const [credits, setCredits] = useState<number>(GIFT_DEFAULT);
  const [custom, setCustom] = useState("");
  const [note, setNote] = useState(GIFT_DEFAULT_NOTE);
  const [confirming, setConfirming] = useState<{ id: string; repeat: boolean } | null>(null);
  const [repeatOf, setRepeatOf] = useState<Gift | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [gifts, setGifts] = useState<Gift[] | null>(null);
  const [info, setInfo] = useState<WalletInfo | null>(null);
  const [lookupErr, setLookupErr] = useState("");

  const loadGifts = useCallback(async () => {
    const r = await api<{ gifts: Gift[] }>("gifts?limit=100", { session });
    if (r.status === 200) setGifts(r.data.gifts || []);
  }, [session]);
  useEffect(() => { void loadGifts(); }, [loadGifts]);

  const w = wallet.trim();
  const wErr = walletProblem(w);
  const amount = custom !== "" ? Math.floor(Number(custom)) : credits;
  const aErr = !Number.isInteger(amount) || amount < 1 ? "Pick an amount." : amount > GIFT_MAX ? `Max ${GIFT_MAX} credits per gift.` : "";
  const reset = () => { setConfirming(null); setRepeatOf(null); };

  const lookup = async (addr = w) => {
    setLookupErr("");
    if (walletProblem(addr)) { setInfo(null); return setLookupErr(walletProblem(addr)); }
    const r = await api<WalletInfo>(`gift-wallet?wallet=${encodeURIComponent(addr)}`, { session });
    if (r.status === 200) setInfo(r.data); else { setInfo(null); setLookupErr(r.data.error || `Lookup failed (HTTP ${r.status}).`); }
  };

  const inflight = useRef(false);
  const send = async () => {
    if (!confirming || inflight.current) return; // a double tap sends once (the server is idempotent per request id too)
    inflight.current = true;
    setBusy(true);
    const r = await api<{ gift: Gift; balance: number; idempotent?: boolean; reason?: string; recent?: Gift }>("gift", { session, body: { wallet: w, credits: amount, note, requestId: confirming.id, confirmRepeat: confirming.repeat } });
    setBusy(false);
    inflight.current = false;
    if (r.status === 200) {
      setMsg({ ok: true, text: `${r.data.idempotent ? "Already sent: " : "Sent "}${r.data.gift.credits} credits to ${short(r.data.gift.wallet)}. Their balance is now ${r.data.balance}.` });
      reset();
      setWallet("");
      setCustom("");
      setCredits(GIFT_DEFAULT);
      setNote(GIFT_DEFAULT_NOTE);
      void loadGifts();
      void lookup(r.data.gift.wallet);
      return;
    }
    if (r.status === 409 && r.data.reason === "recent-gift" && r.data.recent) {
      setRepeatOf(r.data.recent);
      setConfirming({ id: rid(), repeat: true }); // a fresh confirm for the second gift
      setMsg({ ok: false, text: String(r.data.error) });
      return;
    }
    reset();
    setMsg({ ok: false, text: String(r.data.error || `Gift failed (HTTP ${r.status}).`) });
  };

  const reverse = async (g: Gift) => {
    if (!confirm(`Take back ${g.credits} gift credits from ${g.wallet}? Only works while the wallet still has at least that many credits.`)) return;
    const r = await api<{ balance: number }>("gift-reverse", { session, body: { wallet: g.wallet, id: g.id } });
    setMsg(r.status === 200 ? { ok: true, text: `Took back ${g.credits} credits from ${short(g.wallet)}. Balance now ${r.data.balance}.` } : { ok: false, text: String(r.data.error || `Undo failed (HTTP ${r.status}).`) });
    void loadGifts();
    if (info && info.wallet === g.wallet) void lookup(g.wallet);
  };

  return (
    <>
      <section className="card gift" data-testid="admin-gift">
        <h2>Gift credits</h2>
        <p className="dim">Credits land on the wallet's card right away (1 credit = 25¢). No claim step, and it works even if they have never visited: the coins are waiting when they connect. Max {GIFT_MAX} per gift. Logged with your wallet.</p>
        <label>Winner's wallet
          <input value={wallet} onChange={(e) => { setWallet(e.target.value.trim()); reset(); setMsg(null); }} onBlur={() => { if (w && !wErr) void lookup(); }} placeholder="0x…" spellCheck={false} autoCapitalize="none" autoCorrect="off" maxLength={42} data-testid="gift-wallet" />
        </label>
        {w && wErr ? <p className="warn" data-testid="gift-wallet-error">{wErr}</p> : null}
        <div className="gift-amounts" role="group" aria-label="Credits">
          {GIFT_QUICK.map((n) => (
            <button key={n} type="button" className={`btn tiny${custom === "" && credits === n ? " primary" : ""}`} data-testid={`gift-amt-${n}`} onClick={() => { setCredits(n); setCustom(""); reset(); }}>{n}</button>
          ))}
          <label className="gift-custom">Custom
            <input type="number" min={1} max={GIFT_MAX} inputMode="numeric" value={custom} onChange={(e) => { setCustom(e.target.value); reset(); }} placeholder={`1–${GIFT_MAX}`} data-testid="gift-custom" />
          </label>
        </div>
        {custom !== "" && aErr ? <p className="warn" data-testid="gift-amount-error">{aErr}</p> : null}
        <label>Note
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={80} placeholder={GIFT_DEFAULT_NOTE} data-testid="gift-note" />
        </label>
        {!confirming ? (
          <button type="button" className="btn primary" data-testid="gift-review" disabled={!!wErr || !!aErr || busy} onClick={() => { setMsg(null); setConfirming({ id: rid(), repeat: false }); }}>Gift {aErr ? "" : `${amount} `}credits…</button>
        ) : (
          <div className="confirm" data-testid="gift-confirm">
            {repeatOf ? <p className="warn">Already gifted {repeatOf.credits} credits to this wallet at {fmtPT(repeatOf.at)}. Send another gift anyway?</p> : null}
            <p><b>Gift {amount} credits (${(amount * 0.25).toFixed(2)}) to</b><br /><code className="gift-addr">{w}</code><br />Note: {note.trim() || GIFT_DEFAULT_NOTE}</p>
            <button type="button" className="btn primary" data-testid="gift-confirm-yes" disabled={busy} onClick={() => void send()}>{busy ? "Sending…" : repeatOf ? "Yes, send another" : "Yes, gift"}</button>{" "}
            <button type="button" className="btn" data-testid="gift-confirm-no" disabled={busy} onClick={reset}>Cancel</button>
          </div>
        )}
        {msg ? <p className={msg.ok ? "note" : "err"} data-testid="gift-msg">{msg.text}</p> : null}
      </section>

      <section className="card" data-testid="gift-lookup">
        <h2>Check a wallet</h2>
        <div className="xlinks-search">
          <label>Wallet<input id="gift-lookup-q" defaultValue="" placeholder="0x…" spellCheck={false} autoCapitalize="none" autoCorrect="off" maxLength={42} data-testid="gift-lookup-q" onKeyDown={(e) => { if (e.key === "Enter") void lookup((e.target as HTMLInputElement).value.trim()); }} /></label>
          <button type="button" className="btn primary" data-testid="gift-lookup-go" onClick={() => void lookup((document.getElementById("gift-lookup-q") as HTMLInputElement).value.trim())}>Look up</button>
        </div>
        {lookupErr ? <p className="err">{lookupErr}</p> : null}
        {info ? (
          <div data-testid="gift-lookup-result">
            <div className="kpis">
              <div className="kpi" data-testid="gift-balance"><b>{info.balance}</b><span>Coins on card now</span><small>{info.x ? info.x : "no X linked yet"}</small></div>
              <div className="kpi"><b>{info.giftedTotal}</b><span>Gifted (all time)</span><small>{info.gifts.length} gift{info.gifts.length === 1 ? "" : "s"}</small></div>
            </div>
            <p className="dim gift-addr">{info.checksummed}</p>
          </div>
        ) : null}
      </section>

      <section className="card">
        <h2>Recent gifts</h2>
        <button type="button" className="btn tiny" onClick={() => void loadGifts()}>Reload</button>
        <div className="tbl-wrap">
          <table className="tbl" data-testid="gift-table">
            <thead><tr><th>When (PT)</th><th>Wallet</th><th>Credits</th><th>Note</th><th>By</th><th></th></tr></thead>
            <tbody>
              {(gifts || []).map((g) => (
                <tr key={g.id} data-gift={g.id} className={g.reversed ? "dim" : ""}>
                  <td className="nowrap">{fmtPT(g.at)}</td>
                  <td title={g.wallet}><button type="button" className="linkish" onClick={() => void lookup(g.wallet)}>{short(g.wallet)}</button></td>
                  <td>{g.reversed ? <s>{g.credits}</s> : g.credits}</td>
                  <td>{g.note}{g.reversed ? ` · taken back ${fmtPT(g.reversed.at)}` : ""}</td>
                  <td title={g.actor}>{short(g.actor)}</td>
                  <td>{g.reversed ? null : <button type="button" className="btn tiny" data-testid={`gift-undo-${g.id}`} onClick={() => void reverse(g)}>Undo</button>}</td>
                </tr>
              ))}
              {gifts && !gifts.length ? <tr><td colSpan={6} className="dim">No gifts yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
