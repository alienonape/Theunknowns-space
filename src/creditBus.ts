/** Shared coin balance between the walk-in card (WalkIn.tsx) and a running cabinet (Arcade.tsx). Server ledger is the truth. */
type Fn = (n: number, from: string) => void;
let credits = 0;
const subs = new Set<Fn>();
export const creditBus = {
  get: () => credits,
  set(n: number, from = "walkin") {
    const v = Math.max(0, Math.floor(Number(n) || 0));
    if (v === credits) return;
    credits = v;
    for (const f of subs) f(v, from);
  },
  on(f: Fn) {
    subs.add(f);
    return () => void subs.delete(f);
  },
};
if (typeof window !== "undefined") (window as unknown as { __creditBus?: typeof creditBus }).__creditBus = creditBus;
