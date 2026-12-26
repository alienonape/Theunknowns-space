/* Types for the Armory locomotion module (ported unchanged from the live AoA Studio Armory, js/armory_loco.js ar202611191500). */
export const CLIPS: string[];
export function loadLoco(): Promise<unknown>;
export function locoReady(): boolean;
export function rigFor(P: unknown): any;
export function applyClips(R: any, layers: [string, number, number, number][]): { lift: number; hip: number } | null;
export function clipInfo(R: any, name: string): any;
