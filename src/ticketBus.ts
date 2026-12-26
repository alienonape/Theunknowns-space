import { useEffect, useState } from "react";

/** Tickets toward the next Mint Pass (0-4), shared by the walk-in card and a running cabinet. Server values are the truth. */
type Fn = (n: number) => void;
let tickets = 0;
const subs = new Set<Fn>();
export const TICKETS_PER_PASS = 5;
export const ticketBus = {
  get: () => tickets,
  set(n: number) {
    const v = Math.max(0, Math.min(TICKETS_PER_PASS - 1, Math.floor(Number(n) || 0)));
    if (v === tickets) return;
    tickets = v;
    for (const f of subs) f(v);
  },
  on(f: Fn) {
    subs.add(f);
    return () => void subs.delete(f);
  },
};
if (typeof window !== "undefined") (window as unknown as { __ticketBus?: typeof ticketBus }).__ticketBus = ticketBus;
/** Current tickets toward the next pass (0-4), live. */
export function useTickets() {
  const [n, setN] = useState(ticketBus.get());
  useEffect(() => ticketBus.on(setN), []);
  return n;
}
