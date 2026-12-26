import type { ComponentType } from "react";
import type { Connector } from "./store";

/** Coin pack picker handoff (Nov 12): WalkIn registers its PaySheet here so a running cabinet (Arcade.tsx, in the
 *  game chunk) can open the same picker without importing the walk-in module (keeps the chunks separate). */
export type BuySheetProps = { connector: Connector; wallet: string; n: number; what: "play" | "tokens"; onCancel: () => void; onConfirm: (credits: number) => void };
export const buySheet: { C: ComponentType<BuySheetProps> | null } = { C: null };
