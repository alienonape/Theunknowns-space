// Preview vs production isolation: Vercel PREVIEW deployments use "unknowns-preview", production uses "unknowns",
// and no env var can swap those or select "mr:" (Mud Run).
import test from "node:test";
import assert from "node:assert/strict";
import { keyNs } from "./run-store.mjs";

const withEnv = (env, fn) => {
  const old = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { return fn(); } finally {
    for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; }
  }
};

test("key namespace: preview -> unknowns-preview, production -> unknowns (env override ignored on Vercel), never mr", () => {
  withEnv({ VERCEL_ENV: "production", UNKNOWNS_KEY_NS: "unknowns-preview" }, () => assert.equal(keyNs(), "unknowns"));
  withEnv({ VERCEL_ENV: "preview", UNKNOWNS_KEY_NS: "unknowns" }, () => assert.equal(keyNs(), "unknowns-preview"));
  withEnv({ VERCEL_ENV: undefined, UNKNOWNS_KEY_NS: "mr" }, () => assert.equal(keyNs(), "unknowns"));
  withEnv({ VERCEL_ENV: undefined, UNKNOWNS_KEY_NS: "unknowns-preview" }, () => assert.equal(keyNs(), "unknowns-preview"));
});
