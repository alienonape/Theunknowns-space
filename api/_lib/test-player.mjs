/**
 * PREVIEW ONLY "Pretend player" (Nov 12 2026): a test player with no wallet and no X, for trying the arcade on the preview.
 * Same server-side guard as pretend purchases (pretendAllowed): never production, never PAY_MODE=live, never a
 * theunknowns.space host, and on Vercel only the Preview env with PRETEND_PAY=1. Test wallets start with 0x7e57 AND
 * carry a marker record in this deployment's own key space (unknowns-preview: on Preview), and the marker only counts
 * while pretendAllowed() is true. Test players never reach a leaderboard or a prize hold.
 */
import { getJSON } from "./admin-store.mjs";
import { pretendAllowed } from "./pay-core.mjs";

export const TEST_PREFIX = "0x7e57";
const lc = (a) => String(a || "").trim().toLowerCase();
export const testKey = (w) => `gate/test/${lc(w)}.json`;
export const looksTest = (w) => /^0x7e57[0-9a-f]{36}$/.test(lc(w));

/** The test record for this wallet, or null (always null where pretend play is not allowed). */
export async function testPlayerOf(wallet) {
  const w = lc(wallet);
  if (!looksTest(w) || !pretendAllowed("")) return null;
  const rec = await getJSON(testKey(w)).catch(() => null);
  return rec && rec.test === true ? rec : null;
}
export async function isTestPlayer(wallet) {
  return !!(await testPlayerOf(wallet));
}
