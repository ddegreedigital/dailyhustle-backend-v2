#!/usr/bin/env node
/**
 * Create any database indexes the models declare (unique keys, the 90-day
 * expiry on the message log, lookups used by the new features). Only adds;
 * it never drops an index. Safe to run on every deploy.
 *   DATABASE_URL=... node scripts/ensure-indexes.js
 */
const run = require("./_db");

run(async () => {
  const models = require("../src/models");
  for (const [name, model] of Object.entries(models as Record<string, { createIndexes?: () => Promise<unknown> }>)) {
    if (!model || typeof model.createIndexes !== "function") continue;
    try {
      await model.createIndexes();
      console.log(`ok    ${name}`);
    } catch (e) {
      console.log(`FAIL  ${name}: ${e.message}`);
    }
  }
});
