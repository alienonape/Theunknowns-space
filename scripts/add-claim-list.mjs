#!/usr/bin/env node
// Shortcut: node scripts/add-claim-list.mjs --name <collab> --file list.csv --per-address 5 --cap 250 [--label "XYZ collab"] [--off]
// Same as `node scripts/admin.mjs add-list …` (server-side admin API, ADMIN_API_KEY from .admin.env, audited as assistant-cli).
process.argv.splice(2, 0, "add-list");
await import("./admin.mjs");
