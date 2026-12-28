/**
 * Does the real money cover what DailyHustle's database says it holds?
 *
 * Owed (database): every worker's wallet + every employer's wallet + the
 * platform wallet + withdrawals already taken from workers' wallets but not
 * yet sent by Paystack.
 * Held (real): DailyHustle's Paystack balance (read from Paystack, or typed
 * from the dashboard if Paystack can't be reached) + the company bank account
 * balance Finance types in, for money settled out of Paystack and not spent
 * + the prepaid balance at the bills provider (VTpass), which pays workers'
 * airtime, data and bills.
 * Difference = held - owed. Below zero means money is missing and must be
 * found before more is paid out. Each check is saved with who ran it.
 */
const { walletModel, transactionModel, reconciliationModel } = require("../models");
const { AppError } = require("../middleware/error");

interface ActorInfo {
  _id?: unknown;
  first_name?: string;
  last_name?: string;
  name?: string;
  email?: string;
}

interface ReconcileBody {
  bank_balance?: unknown;
  bank_as_of?: string | number | Date;
  paystack_balance?: unknown;
  bills_balance?: unknown;
  note?: unknown;
}

const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const TOLERANCE = 100; // naira: rounding and timing noise

const owedNow = async () => {
  const w = (await walletModel.aggregate([{ $group: { _id: "$account", balance: { $sum: "$balance" } } }])) as Array<{ _id: string; balance: number }>;
  const by: Record<string, number> = Object.fromEntries((w || []).map((x) => [x._id, r2(x.balance)]));
  const wd = await transactionModel.aggregate([
    { $match: { type: "Debit", status: { $in: ["pending", "held_kyc"] }, description: /withdraw|cashout/i } },
    { $group: { _id: null, amount: { $sum: "$amount" } } },
  ]);
  const workers = by.User || 0;
  const employers = by.Advertiser || 0;
  const platform = by.Admin || 0;
  const withdrawals_waiting = r2((wd && wd[0] && wd[0].amount) || 0);
  return { workers, employers, platform, withdrawals_waiting, total: r2(workers + employers + platform + withdrawals_waiting) };
};

const run = async (body: ReconcileBody = {}, actor: ActorInfo = {}, paystack = require("../thirdParty/paystack")) => {
  const bank = Number(body.bank_balance);
  if (!(Number.isFinite(bank) && bank >= 0)) throw new AppError(400, "Enter the company bank account balance (0 if none).");
  const asOf = body.bank_as_of ? new Date(body.bank_as_of) : new Date();
  if (isNaN(asOf.getTime())) throw new AppError(400, "Enter the date of the bank balance.");
  let ps: number;
  let source: string;
  if (typeof body.paystack_balance !== "undefined" && body.paystack_balance !== null && body.paystack_balance !== "") {
    ps = Number(body.paystack_balance);
    source = "typed from dashboard";
    if (!(Number.isFinite(ps) && ps >= 0)) throw new AppError(400, "Enter the Paystack balance as a number.");
  } else {
    ps = await paystack.getBalance();
    source = "read from Paystack";
  }
  // Bills provider float (only once bills are switched on).
  let billsFloat = 0;
  let billsSource: string | null = null;
  const bills = require("../thirdParty/bills");
  if (typeof body.bills_balance !== "undefined" && body.bills_balance !== null && body.bills_balance !== "") {
    billsFloat = Number(body.bills_balance);
    billsSource = "typed from dashboard";
    if (!(Number.isFinite(billsFloat) && billsFloat >= 0)) throw new AppError(400, "Enter the bills provider balance as a number.");
  } else if (bills.enabled()) {
    billsFloat = await bills.balance();
    billsSource = "read from the provider";
  }
  const owed = await owedNow();
  const held = { paystack: r2(ps), paystack_source: source, bank: r2(bank), bank_as_of: asOf, bills_float: r2(billsFloat), bills_source: billsSource, total: r2(ps + bank + billsFloat) };
  const difference = r2(held.total - owed.total);
  const status = Math.abs(difference) <= TOLERANCE ? "matches" : difference < 0 ? "short" : "over";
  const who = [actor.first_name, actor.last_name].filter(Boolean).join(" ") || actor.name || actor.email || "Staff";
  const doc = await reconciliationModel.create({ owed, held, difference, status, note: String(body.note || "").slice(0, 300), by: actor._id, by_name: who });
  return { id: doc._id, owed, held, difference, status, tolerance: TOLERANCE };
};

const history = async () => reconciliationModel.find({}).sort({ createdAt: -1 }).limit(20).lean();

module.exports = { run, history, owedNow, TOLERANCE };
