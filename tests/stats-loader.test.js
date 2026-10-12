import test from "node:test";
import assert from "node:assert/strict";
import { createStatsLoader } from "../src/stats-loader.js";

test("stats coalesces repeated requests, limits load, and releases capacity", async () => {
  let release;
  let calls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const load = createStatsLoader({ maximum: 1,
    getStats: async () => { calls++; await gate; return { counts: {} }; },
    getLicense: async () => { throw Object.assign(new Error("missing"), { statusCode: 404 }); },
    getFreeKey: async () => { throw new Error("unavailable"); }
  });
  const first = load("user");
  assert.equal(load("user"), first);
  await assert.rejects(load("other"), { statusCode: 429 });
  release();
  assert.deepEqual(await first, { stats: { counts: {} }, license: null });
  await load("other");
  assert.equal(calls, 2);
});
