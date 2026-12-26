/** /nimda Gift credits (owner → any wallet, straight onto the server ledger). 1 credit = 1 coin = $0.25. */
export const GIFT_MAX = 100; // per gift
export const GIFT_DEFAULT = 20; // standard Scrapyard winner gift (preselected)
export const GIFT_QUICK = [5, 10, 20, 25, 50, 100];
export const GIFT_DEFAULT_NOTE = "Scrapyard winner";
export const GIFT_NOTE_MAX = 80;
/** A second gift to the same wallet inside this window needs an explicit "send anyway" (stops accidental doubles). */
export const GIFT_REPEAT_MS = 10 * 60_000;
/** Safety ceiling on all gifts together per Pacific day (credits). */
export const GIFT_DAILY_MAX = 2000;
/** Players see the "You received N gift credits" toast for gifts newer than this. */
export const GIFT_NOTICE_MS = 30 * 86_400_000;
export const GIFT_SOURCE = "gift";
