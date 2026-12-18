#!/usr/bin/env node
/**
 * Platform wallet correction.
 *
 * Before backend v10, every employer wallet top-up by Paystack was also added
 * to the platform ("Admin") wallet, so the platform wallet shows more money
 * than it really holds. This script works out by how much.
 *
 * Dry run (changes nothing):
 *   DATABASE_URL=... node scripts/reconcile-platform-wallet.js --before=2026-12-20T00:00:00Z
 *     --before = the moment backend v10 went live on this database.
 *
 * Apply (Finance decision; take a database backup first):
 *   ... --before=... --apply --confirm=<the exact amount the dry run printed>
 * Applying lowers the platform wallet by that amount and records a
 * "platform_wallet_correction" transaction. It refuses to run twice.
 */
const run = require("./_db");

const arg = (k) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split("=").slice(1).join("=") : null; };
const before = new Date(arg("before") || "");
if (isNaN(before.getTime())) {
  console.error("Give --before=<date and time backend v10 went live>, e.g. --before=2026-12-20T00:00:00Z");
  process.exit(2);
}
const apply = process.argv.includes("--apply");
const confirm = Number(arg("confirm"));
const r2 = (n) => Math.round(n * 100) / 100;
const naira = (n) => `NGN ${r2(n).toLocaleString("en-NG", { minimumFractionDigits: 2 })}`;

run(async (mongoose) => {
  const { walletModel, transactionModel } = require("../src/models");
  const done = await transactionModel.findOne({ description: "platform_wallet_correction" }).lean();
  if (done) {
    console.log(`Already corrected on ${done.createdAt.toISOString()} by ${naira(done.amount)}. Nothing to do.`);
    return;
  }
  // Card/transfer top-ups processed by the old code (bank-transfer invoices
  // are new in v10 and never touched the platform wallet).
  const [row] = await transactionModel.aggregate([
    { $match: { description: "wallet_funding", type: "Credit", status: "success", createdAt: { $lt: before }, "metadata.channel": { $ne: "bank transfer (invoice)" } } },
    { $group: { _id: null, total: { $sum: "$amount" }, n: { $sum: 1 } } },
  ]);
  const over = r2(row ? row.total : 0);
  const admin = await walletModel.findOne({ account: "Admin" }).lean();
  const bal = admin ? admin.balance : 0;
  console.log(`Platform wallet now:              ${naira(bal)}`);
  console.log(`Top-ups counted twice (${row ? row.n : 0}):        ${naira(over)}`);
  console.log(`Platform wallet after correction: ${naira(bal - over)}`);
  if (bal - over < 0) console.log("\nWARNING: the corrected balance is below zero. Do not apply; ask a developer to check the payout history first.");
  if (!apply) {
    console.log(`\nDry run only. To apply: --apply --confirm=${over}`);
    return;
  }
  if (r2(confirm) !== over) {
    console.error(`\n--confirm must equal ${over} exactly. Nothing changed.`);
    process.exit(1);
  }
  if (bal - over < 0) { console.error("Refusing: the result would be negative."); process.exit(1); }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await walletModel.updateOne({ _id: admin._id }, { $inc: { balance: -over } }, { session });
      await transactionModel.create([{
        reference: `PLATFORM-CORRECTION-${Date.now()}`, amount: over, type: "Debit", status: "success",
        description: "platform_wallet_correction",
        metadata: { reason: "Employer top-ups before backend v10 were also added to the platform wallet", before: before.toISOString(), count: row ? row.n : 0 },
      }], { session });
    });
  } finally {
    await session.endSession();
  }
  console.log(`\nApplied. Platform wallet lowered by ${naira(over)}.`);
});
