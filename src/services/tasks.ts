const {
  taskModel,
  userModel,
  taskProofModel,
  advertiserModel,
  adminModel,
  walletModel,
  transactionModel,
  notificationModel,
} = require("../models");
const validation = require("./validation/task");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper, wrapper } = require("../utils/wrappers");
const { AppError, formatValidationMessage } = require("../middleware/error");
const notificationService = require("./notifications");
const taskProofService = require("./taskProof");
const trailService = require("./trails");
const mongoose = require("mongoose");
const { listToCsv } = require("../utils/listToCsv");
const logger = require("../logger");
const pricing = require("../utils/pricing");
const spendRules = require("../utils/spendRules");
const workflows = require("../utils/workflows");
const { SUBMITTED_PROOF_OR } = require("../utils/submittedProof");
const politicalRules = require("../utils/political");
const { flagSubmissions } = require("../utils/reviewFlags");
const policy = require("../utils/policy");
const trust = require("./trust");
const screening = require("./screening");
const proofChecks = require("./proofChecks");
const pacing = require("./pacing");
const bankTemplate = require("../utils/bankTemplate");
const dataWorkRules = require("../utils/dataWork");
const creativeRules = require("../utils/creative");
const ugcRules = require("../utils/ugc");
const fmcgRules = require("../utils/fmcg");
const businessRules = require("../utils/businessAccounts");
const specialRules = require("../utils/specialTask");
const dataWork = require("./dataWork");
const BANK_MAX_WAITING = 50;
const SETTLE_DAYS = 90;
const BUNDLE = require("../utils/bundleKey");
const reviewFlow = require("../utils/reviewFlow");
const taskLinks = require("../utils/taskLinks");
const webhooks = require("./webhooks");

class TaskService extends BaseService {
  constructor() {
    super(taskModel, validation);
  }

  create = asyncLibWrapper(async (params, currentUser: { _id?: unknown; type?: string; first_name?: string; last_name?: string; name?: string; email?: string } = {}, req = null) => {
    require("../utils/cleanText").campaign(params);
    const { error } = this.validation.create(params);
    if (error) throw new AppError(400, error.details[0].message);

    const isAdvertiser = currentUser.type?.toLowerCase() === "advertiser";
    if (isAdvertiser && specialRules.isSpecial(params.category)) {
      throw new AppError(400, "Special Tasks are created by DailyHustle staff.");
    }
    // Bundle step details come only from the bundles service (a Symbol key).
    const bundle = params[BUNDLE];
    delete params[BUNDLE];
    delete params.bundle_id; delete params.bundle_step; delete params.bundle_rule; delete params.bundle_name;
    if (bundle) {
      params.bundle_id = bundle.id;
      params.bundle_step = bundle.step;
      params.bundle_rule = bundle.rule || null;
      params.bundle_name = bundle.name || null;
    }
    // AI data work: items come with the task, and the budget is sized from
    // them (every item times the overlap, plus the hidden test answers).
    let dataItems = null;
    if (params.category === dataWorkRules.CATEGORY) {
      try {
        const settings = dataWorkRules.cleanSettings(params.data || {}, params.sub_category);
        const { items, tests } = dataWorkRules.cleanItems(params.data && params.data.items, settings);
        const need = dataWorkRules.answersNeeded(settings, items.length);
        params.data = { ...settings, items_total: items.length, tests_total: tests.length, counts: { real: 0, test: 0 } };
        params.slots = { ...(params.slots || {}), max: need.total };
        dataItems = { items, tests };
      } catch (m) {
        if (m instanceof AppError) throw m;
        throw new AppError(400, String(m));
      }
    } else {
      delete params.data;
    }
    // Creative briefs: the employer pays upfront for up to N picks (1-10) and
    // only the entries they choose are paid out; the rest comes back on close.
    let isBrief = false;
    if (params.category === creativeRules.CATEGORY) {
      try {
        const brief = creativeRules.cleanBrief(params.creative || {}, params.sub_category);
        const picks = Math.round(Number(params.slots?.max));
        if (!(picks >= 1 && picks <= 10)) throw "Choose how many entries you may pick: 1 to 10.";
        params.creative = { ...brief, entries: 0, deadline_at: null, review_until: null, settled_at: null };
        params.slots = { ...(params.slots || {}), max: picks };
        isBrief = true;
      } catch (m) {
        if (m instanceof AppError) throw m;
        throw new AppError(400, String(m));
      }
    } else {
      delete params.creative;
    }
    // Political Campaign: verified political accounts only, inside the legal
    // campaign window, Nigeria only, ID-checked workers who opted in.
    let isPolitical = false;
    if (politicalRules.isPolitical(params.category)) {
      const ptype = politicalRules.typeOf(params.sub_category);
      if (isAdvertiser) {
        const adv = await advertiserModel.findById(currentUser._id).select("political").lean();
        const pa = (adv && adv.political) || {};
        if (pa.status !== "approved") throw new AppError(403, "Political jobs need a verified political account. Apply under Settings, Political account.");
        if (pa.org_type === "civic" && !(ptype && ptype.civic)) throw new AppError(403, "Civic groups can post Voter Education only, never for a party or candidate.");
      }
      try {
        params.political = politicalRules.cleanPolitical(params.political || {}, params.sub_category);
      } catch (m) {
        if (m instanceof AppError) throw m;
        throw new AppError(400, m.message || String(m));
      }
      params.countries = ["Nigeria"];
      params.country = "Nigeria";
      isPolitical = true;
    } else {
      delete params.political;
    }
    // FMCG: store audits, retailer work and consumer tasks, each with its own proof.
    let isFmcg = false;
    if (fmcgRules.isFmcg(params.category)) {
      try { params.fmcg = fmcgRules.cleanFmcg(params.fmcg || {}, params.sub_category); } catch (m) { throw new AppError(400, m.message || String(m)); }
      isFmcg = true;
    } else {
      delete params.fmcg;
    }
    // UGC Creation: creators are hired (1-50 places), not entered; the pay
    // has a floor set by the brief (length, photos, rights, add-ons).
    let isUgc = false;
    let ugcHold = 0;
    if (params.category === ugcRules.CATEGORY) {
      if (!params.ugc) throw new AppError(400, "Post UGC campaigns from the UGC brief form (Campaign types, UGC Creation).");
      try {
        const b = ugcRules.cleanBrief(params.ugc, params.sub_category);
        const places = Math.round(Number(params.slots?.max));
        if (!(places >= 1 && places <= 50)) throw "Choose how many creators to hire: 1 to 50.";
        const floor = pricing.minimumPrice(params.category, params.sub_category);
        if (floor === null) throw "This UGC task type isn't available.";
        const least = ugcRules.minPay(b, floor);
        if (!(Number(params.reward?.amount_per_worker) >= least)) throw `For this brief, pay each creator at least ₦${least.toLocaleString("en-NG")}.`;
        ugcHold = b.handling === "reimburse" ? b.reimburse_cap * places : 0;
        params.ugc = { ...b, applications: 0, apply_until: null, settled_at: null, hold: { per: b.reimburse_cap, total: ugcHold, used: 0, refunded: 0 } };
        params.slots = { ...(params.slots || {}), max: places };
        isUgc = true;
      } catch (m) {
        if (m instanceof AppError) throw m;
        throw new AppError(400, String(m));
      }
    } else {
      delete params.ugc;
    }
    // Account Opening (employer campaigns): the provider pays per confirmed
    // step; each entry is budgeted at the most one customer can earn.
    let isAccount = false;
    if (params.category === bankTemplate.CATEGORY) {
      if (!isAdvertiser) throw new AppError(400, "Staff create account opening jobs as Special Tasks.");
      try { params.bank = bankTemplate.forEmployer(params.bank || {}, params.sub_category); } catch (m) { throw new AppError(400, String(m)); }
      params.reward = { ...(params.reward || {}), amount_per_worker: bankTemplate.maxPerEntry(params.bank) };
      // The safety steps (customer does everything on their own phone) are
      // always part of the instructions, whatever else the employer writes.
      const b = bankTemplate.brief(params.bank);
      params.instructions = b.instructions;
      if (String(params.description || "").trim().length < 40) params.description = b.description;
      isAccount = true;
    }
    // Business accounts: email accounts that belong to the business, set up by
    // workers with the business's recovery details (utils/businessAccounts.ts).
    let isBusinessAcct = false;
    if (businessRules.isBusiness(params.category)) {
      try { params.business = businessRules.cleanBusiness(params.business || {}, params.sub_category); } catch (m: any) { throw new AppError(400, m.message || String(m)); }
      const bad = businessRules.engagementProblem([params.title, params.description].join(" "));
      if (bad) throw new AppError(400, bad);
      const least = businessRules.floorFor(pricing.minimumPrice(params.category, params.sub_category), params.business);
      if (!(Number(params.reward?.amount_per_worker) >= least)) throw new AppError(400, `Pay at least ₦${least.toLocaleString("en-NG")} per account${params.business.profile ? " (it includes the profile set-up)" : ""}.`);
      isBusinessAcct = true;
    } else {
      delete params.business;
    }
    // Several links in one task (up to 10): each worker proves every link.
    try { params.links = taskLinks.clean(params.links, params.category); } catch (m) { throw new AppError(400, String(m)); }
    if (params.links.length) params.task_site = params.links[0].url;
    const nLinks = taskLinks.count(params);
    const perWorker = Number(params.reward?.amount_per_worker);
    const workers = Number(params.slots?.max);

    if (isAdvertiser) {
      // The server sets the price. Whatever total the browser sent is ignored.
      let q;
      try {
        q = pricing.quote({
          category: params.category,
          subCategory: params.sub_category,
          perWorker,
          workers,
          links: nLinks,
          ...(bundle && bundle.fee_rate ? { feeRate: bundle.fee_rate } : {}),
          ...((isBrief || isUgc) && { minWorkers: 1 }),
        });
      } catch (message) {
        throw new AppError(400, String(message));
      }
      // The brief must pass the campaign policy (no passwords, no pay-to-work,
      // honest reviews, no collecting other people's data).
      const verdict = policy.check({ title: params.title, description: [params.description, isFmcg ? [params.fmcg.brand, params.fmcg.products.join(" "), (params.fmcg.questions || []).map((q) => `${q.question} ${q.options.join(" ")}`).join("\n")].join("\n") : "", isBrief ? params.creative.brief : "", isUgc ? [params.ugc.brief, params.ugc.messages.join("\n"), params.ugc.must_show].join("\n") : "", isPolitical ? params.political.sponsor : "", isPolitical && params.political.poll ? params.political.poll.questions.map((q) => `${q.question} ${q.options.join(" ")}`).join("\n") : ""].filter(Boolean).join("\n"), instructions: [params.instructions, isBrief ? params.creative.script : "", isUgc ? params.ugc.script : ""].filter(Boolean).join("\n") });
      if (!verdict.ok) {
        throw new AppError(400, verdict.issues.filter((i) => i.level === "block").map((i) => i.message).join(" "));
      }
      params.reward = { ...params.reward, amount: q.total, amount_per_worker: q.perWorker, spent: 0, fee: q.fee, fee_rate: q.fee_rate, vat: q.vat, vat_rate: q.vat_rate };
      params.slots = { max: q.workers, used: 0, submissions: 0 };
      // Employers cannot set these; only the admin flow can.
      params.admin_approval_status = "pending";
      params.is_admin_created = false;
      delete params.closed_at;
      delete params.refunded_amount;
    } else {
      if (!(perWorker > 0) || !(workers > 0)) {
        throw new AppError(400, "Amount per worker and workers needed are required.");
      }
      // Admin-created tasks are funded from the platform wallet; no fee.
      params.reward = { ...params.reward, amount: pricing.round2(perWorker * workers), spent: 0 };
      // DailyHustle's wallet must cover this task on top of what live
      // platform-paid tasks may still pay out.
      await this._assertPlatformCovers(params.reward.amount);
      // Big budgets wait for a second staff member (never the creator).
      const who = [currentUser.first_name, currentUser.last_name].filter(Boolean).join(" ") || currentUser.name || currentUser.email || "Staff";
      const over = spendRules.get().second_approval_over;
      if (spendRules.needsSecondApproval(params.reward.amount)) {
        params.admin_approval_status = "pending";
        params.spend_approval = { status: "waiting", budget: params.reward.amount, over, requested_by: currentUser._id, requested_by_name: who, requested_at: new Date() };
      } else {
        params.admin_approval_status = "approved";
        params.spend_approval = { status: "not_needed", budget: params.reward.amount, over, requested_by: currentUser._id, requested_by_name: who, requested_at: new Date() };
      }
    }

    // Every campaign runs with a workflow built from its type's default.
    // The current employer app sends only approval.mode; keep that choice.
    const wfIn = { ...(params.approval?.mode && { review: params.approval.mode }), ...(params.workflow || {}) };
    params.workflow = workflows.resolve(params.category, wfIn, { admin: !isAdvertiser });
    // Reviews: the steps workers see depend on the kind (Open: write your
    // own; Closed: copy the text you are given).
    if (params.category === "Review") {
      params.review_type = reviewFlow.kind(params);
      params.workflow = { ...params.workflow, steps: reviewFlow.stepsFor(params) };
    }
    // A closed review needs one review text per worker.
    if (params.review_type === "Closed") {
      // Trimmed, with repeats removed: every worker must get a different text.
      const opts = reviewFlow.tidy(params.closed_review_options);
      if (opts.some((o: string) => o.length > 4000)) {
        throw new AppError(400, "Each review text must be 4,000 characters or fewer.");
      }
      params.closed_review_options = opts;
      // Exactly one review per worker: as many workers as reviews.
      const bad = reviewFlow.countProblem(opts.length, workers);
      if (bad) throw new AppError(400, bad);
    }
    // The review after Account Opening checks the worker's own verified name.
    if (params.bundle_rule === "own_account" || params.bundle_rule === "own_email") {
      params.workflow = { ...params.workflow, requirements: { ...(params.workflow.requirements || {}), kyc: true } };
    }
    if (isPolitical) {
      // Each political task type has its own proof; polls ask their questions.
      const t = politicalRules.typeOf(params.sub_category);
      params.workflow = {
        ...params.workflow,
        proof: politicalRules.proofFor(params.sub_category, params.political),
        review: t.review,
        spot_pct: 0,
        repeat: "once",
        requirements: { ...(params.workflow.requirements || {}), kyc: true },
      };
    }
    if (isFmcg) {
      const ft = fmcgRules.typeOf(params.sub_category);
      params.workflow = {
        ...params.workflow,
        proof: fmcgRules.proofFor(params.sub_category, params.fmcg),
        review: ft.review,
        spot_pct: ft.review === "Auto" ? 10 : 0,
        repeat: ft.gps ? "multi" : "once",
        requirements: { ...(params.workflow.requirements || {}), kyc: Boolean(ft.gps || ft.promo) },
      };
    }
    if (isUgc) {
      // The UGC job runs through its own steps (services/ugc.js), reviewed by the employer.
      params.workflow = {
        ...params.workflow,
        steps: ugcRules.STEPS,
        proof: [],
        review: "Self",
        spot_pct: 0,
        repeat: "once",
        time_limit_minutes: params.ugc.deliver_days * 1440,
        requirements: { ...(params.workflow.requirements || {}), kyc: true },
      };
    }
    if (isBusinessAcct) {
      params.instructions = businessRules.instructionsFor(params.sub_category, params.business);
      params.workflow = {
        ...params.workflow,
        steps: businessRules.STEPS,
        proof: businessRules.proofFor(params.sub_category, params.business),
        review: "Self",
        spot_pct: 0,
        repeat: "multi",
      };
    }
    if (!isAdvertiser && specialRules.isSpecial(params.category) && !(params.bank && params.bank.template === bankTemplate.KEY)) {
      try { params.special = specialRules.clean(params.special || {}); } catch (m: any) { throw new AppError(400, m.message || String(m)); }
      params.workflow = { ...params.workflow, ...specialRules.workflowFor(params.special, (params.approval && params.approval.mode) || params.workflow.review) };
    }
    // Bank account opening template (staff only): fixed workflow and settings.
    if (!isAdvertiser && (params.template === bankTemplate.KEY || (params.bank && params.bank.template === bankTemplate.KEY))) {
      try { params.bank = bankTemplate.clean(params.bank || {}); } catch (m) { throw new AppError(400, String(m)); }
      // Each entry earns per milestone; the budget allows for the most one entry can earn.
      const most = bankTemplate.maxPerEntry(params.bank);
      params.reward = { ...params.reward, amount_per_worker: most, amount: pricing.round2(most * Number(params.slots && params.slots.max || 0)), spent: 0 };
      params.workflow = { ...params.workflow, ...bankTemplate.workflow() };
      params.task_site = params.bank.link;
    } else if (isAccount) {
      params.workflow = { ...params.workflow, ...bankTemplate.workflow() };
      params.task_site = params.bank.link;
    } else {
      delete params.bank;
    }
    // Staff campaigns (Special Tasks included) keep to the minimum pay set on
    // the Prices page, like employers' campaigns. Platform-made templates
    // (account opening) are priced by their milestones, checked the same way.
    if (!isAdvertiser) {
      const one = pricing.minimumPrice(params.category, params.sub_category);
      if (one === null) throw new AppError(400, `"${params.sub_category}" under "${params.category}" isn't on the price list, or is paused. Add it or switch it on in Prices first.`);
      const floor = pricing.round2(one * nLinks);
      const per = Number(params.reward && params.reward.amount_per_worker);
      if (!(per >= floor)) throw new AppError(400, `Pay at least ₦${floor.toLocaleString("en-NG")} per ${specialRules.isSpecial(params.category) ? "entry" : "worker"} for "${params.sub_category}" (the minimum set in Prices).`);
    }
    // Special Tasks (staff): what each entry needs, limits, and repeats.
    if (!isAdvertiser && specialRules.isSpecial(params.category) && !(params.bank && params.bank.template === bankTemplate.KEY)) {
      try { params.special = specialRules.clean(params.special || {}); } catch (m: unknown) { throw new AppError(400, (m as { message?: string })?.message || String(m)); }
      params.workflow = { ...params.workflow, ...specialRules.workflowFor(params.special, (params.approval && params.approval.mode) || params.workflow.review) };
    } else {
      delete params.special;
    }
    delete params.template;
    // Employers may ask for exceptions; an admin decides.
    const special = workflows.isSpecial(params.category);
    params.exceptions = isAdvertiser
      ? {
        repeat: !special && params.request_repeat === true ? "pending" : "none",
        reuse: !special && params.request_reuse === true ? "pending" : "none",
      }
      : { repeat: params.workflow.repeat === "multi" ? "approved" : "none", reuse: params.allow_reuse === true ? "approved" : "none" };
    delete params.request_repeat;
    delete params.request_reuse;
    delete params.allow_reuse;
    params.approval = { ...(params.approval || {}), mode: params.workflow.review };
    params.audience = params.audience === "favourites" ? "favourites" : "all";
    // Start/end dates and daily limit (optional).
    params.schedule = pacing.clean(params.schedule, params.slots && params.slots.max);
    if (!params.schedule) delete params.schedule;
    delete params.pace;
    // Screening questions: answers are kept apart from what workers see.
    const scr = screening.prepare(params.screening);
    delete params.screening_key;
    if (scr) Object.assign(params, scr);
    else delete params.screening;
    if (Array.isArray(params.countries)) {
      params.countries = [...new Set(params.countries.map((c) => String(c).trim()).filter(Boolean))].slice(0, 60);
    }

    // Normalize duration strings (e.g. "60 minutes", "7 days") to the task schema enum
    const VALID_DURATIONS = [
      "Less than 1 minute",
      "1-5 minutes",
      "5-10 minutes",
      "10-30 minutes",
      "30-60 minutes",
      "More than 1 hour",
    ];
    if (params.min_duration && !VALID_DURATIONS.includes(params.min_duration)) {
      const raw = String(params.min_duration).toLowerCase();
      const num = parseFloat(raw);
      if (/day|hour|hr/.test(raw) || (Number.isFinite(num) && num > 60)) {
        params.min_duration = "More than 1 hour";
      } else if (Number.isFinite(num)) {
        params.min_duration =
          num < 1 ? "Less than 1 minute" :
          num <= 5 ? "1-5 minutes" :
          num <= 10 ? "5-10 minutes" :
          num <= 30 ? "10-30 minutes" :
          "30-60 minutes";
      } else {
        params.min_duration = "30-60 minutes";
      }
    }

    let doc;

    if (isAdvertiser) {
      // UGC: what creators may be paid back for buying the product is held too.
      const total = pricing.round2(params.reward.amount + ugcHold);
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          // Debit only if the balance covers it, in one step, so two campaigns
          // posted at the same moment can't both spend the same money.
          const debited = await walletModel.findOneAndUpdate(
            { advertiser_id: params.advertiser_id, balance: { $gte: total } },
            { $inc: { balance: -total } },
            { session, new: true },
          );
          if (!debited) {
            throw new AppError(400, "Insufficient funds, please fund your wallet.");
          }

          [doc] = await this.model.create([params], { session });
          if (dataItems) await dataWork.saveItems(doc, dataItems.items, dataItems.tests, session);

          const adminWallet = await walletModel.findOne({ account: "Admin" }).session(session);
          if (!adminWallet) throw new AppError(500, "Admin wallet not found.");
          await walletModel.findByIdAndUpdate(
            adminWallet._id,
            { $inc: { balance: total } },
            { session },
          );

          await transactionModel.create(
            [
              {
                reference: `TASK-${doc._id}-${Date.now()}`,
                amount: total,
                currency: params.reward.currency || "NGN",
                status: "success",
                type: "Debit",
                description: `Task creation: ${doc.title}`,
                advertiser_id: params.advertiser_id,
                is_task: true,
                task_id: doc._id,
              },
              {
                reference: `ADMIN-TASK-${doc._id}-${Date.now()}`,
                amount: total,
                currency: params.reward.currency || "NGN",
                status: "success",
                type: "Credit",
                description: `Task creation revenue: ${doc.title}`,
                is_task: true,
                task_id: doc._id,
              },
            ],
            { session, ordered: true },
          );
        });
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (err && err.name === "ValidationError") {
          throw new AppError(400, formatValidationMessage(err));
        }
        logger.error(err);
        throw new AppError(500, "We couldn't complete your campaign payment right now. No money was taken from your wallet — please try again.");
      } finally {
        await session.endSession();
      }
    } else {
      doc = await this.model.create(params);
      if (!doc) throw new AppError(500, "Internal server error.");
      if (dataItems) {
        try {
          await dataWork.saveItems(doc, dataItems.items, dataItems.tests);
        } catch (err) {
          await this.model.deleteOne({ _id: doc._id });
          throw err;
        }
      }
    }

    // Notify admins about new task requiring approval if advertiser is creating the task
    if (isAdvertiser) {
      this._notifyAdminsTaskCreated(doc);
      if (req) {
        trailService.create(req, "Campaign", "CREATE", {
          task_id: doc._id,
          task_title: doc.title,
        });
      }
    }

    if (currentUser.type?.toLowerCase() === "admin" && doc.admin_approval_status === "approved") {
      this._notifyActiveUsers(doc);
    }

    return doc;
  });

  /**
   * What live platform-paid tasks may still pay out: budget minus what's been
   * paid, for staff-created tasks that are live or waiting for approval.
   */
  _platformCommitted = async (excludeId?: unknown) => {
    // The platform wallet also holds employers' campaign money, so a Special
    // Task may only use what's left after every live campaign is covered.
    const o = await require("./ledger").owed();
    let mine = 0;
    if (excludeId) {
      const t = await taskModel.findById(excludeId).select("slots reward is_admin_created").lean();
      if (t && t.is_admin_created) mine = Math.max(0, Number(t.reward?.amount || 0) - Number(t.reward?.spent || 0));
    }
    // VAT collected on fees belongs to the tax office until it's paid.
    const vatOwed = await require("./vat").owed();
    // Rewards and bonuses DailyHustle owes but couldn't pay yet come first.
    const prm = require("../models").platformRewardModel;
    const q = prm ? await prm.aggregate([{ $match: { status: "queued" } }, { $group: { _id: null, a: { $sum: "$amount" } } }]) : [];
    const queued = (q && q[0] && q[0].a) || 0;
    return pricing.round2(Math.max(0, o.employer + o.special + vatOwed + queued - mine));
  };

  _assertPlatformCovers = async (amount: number, excludeId?: unknown) => {
    const wallet = await walletModel.findOne({ account: "Admin" }).select("balance").lean();
    if (!wallet) throw new AppError(500, "DailyHustle's wallet was not found.");
    const committed = await this._platformCommitted(excludeId);
    const free = pricing.round2((wallet.balance || 0) - committed);
    if (free < amount) {
      const n = (x: number) => `₦${Number(x).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
      throw new AppError(400, `DailyHustle's wallet can't cover this. It holds ${n(wallet.balance || 0)}, live campaigns, Special Tasks and VAT owed take ${n(committed)}, so ${n(Math.max(0, free))} is free and this task needs ${n(amount)}. Add money to DailyHustle's wallet (Approvals page) or lower the budget.`);
    }
    return { balance: wallet.balance || 0, committed, free };
  };

  /** Special Tasks waiting for a second approval, newest first, plus the last decided ones. */
  spendApprovals = asyncLibWrapper(async () => {
    const pick = "title description category sub_category reward slots spend_approval advertiser_id createdAt admin_approval_status admin_rejection_reason";
    const waiting = await taskModel.find({ "spend_approval.status": "waiting", is_archived: { $ne: true } }).select(pick).populate("advertiser_id", "company_name first_name last_name").sort({ createdAt: -1 }).limit(200).lean();
    const decided = await taskModel.find({ "spend_approval.status": { $in: ["approved", "rejected"] } }).select(pick).populate("advertiser_id", "company_name first_name last_name").sort({ "spend_approval.decided_at": -1 }).limit(30).lean();
    const wallet = await walletModel.findOne({ account: "Admin" }).select("balance").lean();
    const o = await require("./ledger").owed();
    const vatOwed = await require("./vat").owed();
    const prm = require("../models").platformRewardModel;
    const qa = prm ? await prm.aggregate([{ $match: { status: "queued" } }, { $group: { _id: null, a: { $sum: "$amount" } } }]) : [];
    const queuedRewards = pricing.round2((qa && qa[0] && qa[0].a) || 0);
    return { waiting, decided, wallet: { queued_rewards: queuedRewards, balance: (wallet && wallet.balance) || 0, committed: pricing.round2(o.employer + o.special + vatOwed), employer_owed: o.employer, special_owed: o.special, vat_owed: vatOwed }, rules: spendRules.get() };
  });

  /**
   * Second approval: approve puts the task live; reject keeps it off with a
   * reason. The person who created the task can't decide it.
   */
  decideSpend = asyncLibWrapper(async ({ id, decision, reason }: any, actor: any = {}) => {
    if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Task not found.");
    if (!["approved", "rejected"].includes(decision)) throw new AppError(400, "Choose approve or reject.");
    const why = String(reason || "").trim().slice(0, 500);
    if (decision === "rejected" && why.length < 5) throw new AppError(400, "Say why you're rejecting it, so the creator can fix it.");
    const task = await taskModel.findById(id).select("title reward spend_approval admin_approval_status").lean();
    if (!task || !task.spend_approval || task.spend_approval.status !== "waiting") throw new AppError(400, "This task isn't waiting for a second approval.");
    if (String(task.spend_approval.requested_by) === String(actor._id)) throw new AppError(403, "You created this task, so another staff member must approve it.");
    if (decision === "approved") await this._assertPlatformCovers(Number(task.reward && task.reward.amount) || 0, id);
    const who = [actor.first_name, actor.last_name].filter(Boolean).join(" ") || actor.name || actor.email || "Staff";
    const set: Record<string, any> = { "spend_approval.status": decision, "spend_approval.decided_by": actor._id, "spend_approval.decided_by_name": who, "spend_approval.decided_at": new Date(), "spend_approval.reason": why || null, admin_approval_status: decision, ...(decision === "rejected" && { admin_rejection_reason: why }) };
    const doc = await taskModel.findOneAndUpdate({ _id: id, "spend_approval.status": "waiting", "spend_approval.requested_by": { $ne: actor._id } }, { $set: set }, { new: true });
    if (!doc) throw new AppError(409, "Someone else has just decided this task. Refresh the list.");
    if (decision === "approved") this._notifyActiveUsers(doc);
    return { id: String(doc._id), title: doc.title, decision, by: who };
  });

  /**
   * A Special Task whose budget another staff member rejected: fix it (pay,
   * places) with the normal edit, then send it for a second approval again.
   * The person sending it can't approve it.
   */
  resubmitSpend = asyncLibWrapper(async ({ id, note }: { id: unknown; note?: unknown }, actor: { _id?: unknown; first_name?: string; last_name?: string; name?: string; email?: string } = {}) => {
    if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Task not found.");
    const task = await taskModel.findById(id).select("title reward slots spend_approval admin_approval_status closed_at is_admin_created").lean();
    if (!task || !task.is_admin_created) throw new AppError(404, "Task not found.");
    if (!task.spend_approval || task.spend_approval.status !== "rejected") throw new AppError(400, "Only a Special Task whose budget was rejected can be sent again.");
    if (task.closed_at) throw new AppError(400, "This task is closed. Create a new one instead.");
    const rules = spendRules.get();
    const budget = Number(task.reward && task.reward.amount) || 0;
    const who = [actor.first_name, actor.last_name].filter(Boolean).join(" ") || actor.name || actor.email || "Staff";
    const needs = spendRules.needsSecondApproval(budget);
    const set = {
      spend_approval: {
        status: needs ? "waiting" : "not_needed", budget, over: Number(rules.second_approval_over || 0),
        requested_by: actor._id, requested_by_name: who, requested_at: new Date(),
        resubmitted: true, previous_reason: task.spend_approval.reason || null, note: String(note || "").trim().slice(0, 500) || null,
      },
      admin_approval_status: needs ? "pending" : "approved",
      admin_rejection_reason: null,
    };
    if (!needs) await this._assertPlatformCovers(budget, id);
    const doc = await taskModel.findOneAndUpdate({ _id: id, "spend_approval.status": "rejected" }, { $set: set }, { new: true });
    if (!doc) throw new AppError(409, "Someone else has just changed this task. Refresh the page.");
    if (!needs) this._notifyActiveUsers(doc);
    return { id: String(doc._id), title: doc.title, status: set.spend_approval.status };
  });

  _resolveTaskLinkReferrer = async (referrerId, workerId) => {
    if (!referrerId || !mongoose.isValidObjectId(referrerId)) return null;
    if (String(referrerId) === String(workerId)) return null;

    const referrer = await userModel
      .findOne({ _id: referrerId, is_deleted: { $ne: true } })
      .select("_id");
    return referrer ? referrer._id : null;
  };

  /**
   * Bundles done in order: a later step opens once the worker has sent the
   * step before it. After Account Opening, a closed review opens only when
   * the provider has confirmed an account in the worker's own verified name.
   */
  _checkBundleStep = async (task, user) => {
    if (!task.bundle_id || !task.bundle_rule || !(task.bundle_step > 0)) return;
    const prev = await this.model.findOne({ bundle_id: task.bundle_id, bundle_step: task.bundle_step - 1 }).select("_id title bank").lean();
    if (!prev) return;
    const step = `This is step ${task.bundle_step + 1} of a bundle. `;
    if (task.bundle_rule === "own_account") {
      const proofs = await taskProofModel.find({ task_id: prev._id, user_id: user._id, approval_status: "approved" }).select("src").lean();
      const me = bankTemplate.normName([user.first_name, user.last_name].filter(Boolean).join(" "));
      const mine = me && proofs.some((p) => {
        const theirs = bankTemplate.normName(p.src && p.src.customer_name).split(" ");
        return me.split(" ").every((t) => theirs.includes(t));
      });
      if (!mine) throw new AppError(403, `${step}It's for customers of ${(prev.bank && prev.bank.bank_name) || "the provider"}: open your own account in “${prev.title}”, in your own name. Once the provider confirms it, this review opens.`);
      return;
    }
    if (task.bundle_rule === "own_email") {
      const mine = String(user.email || "").trim().toLowerCase();
      const proofs = await taskProofModel.find({ task_id: prev._id, user_id: user._id, approval_status: "approved" }).select("src").lean();
      const ok = mine && proofs.some((p) => Object.values(p.src || {}).some((v) => typeof v === "string" && v.trim().toLowerCase() === mine));
      if (!ok) throw new AppError(403, `${step}It's for people who joined: sign up in “${prev.title}” with your own email (the one on your DailyHustle account). Once the employer approves your sign-up, this review opens.`);
      return;
    }
    const sent = await taskProofModel.exists({ task_id: prev._id, user_id: user._id, submission_progress: "UPLOADED_PROOF", approval_status: { $in: ["pending", "approved"] } });
    if (!sent) throw new AppError(403, `${step}Finish “${prev.title}” first.`);
  };

  start = asyncLibWrapper(async (params) => {
    const { task_id, user_id, src } = params;

    const user = await userModel.findById(user_id);
    if (!user) throw new AppError(404, "Account not found.");

    const task = await this.model.findById(task_id);
    if (!task || task.is_archived) throw new AppError(404, "Sorry, this task is not available.");
    if (task.admin_approval_status !== "approved") {
      throw new AppError(403, "This task is not yet approved.");
    }
    if (task.status === false || task.closed_at || task.completion_status === "Completed") {
      throw new AppError(400, "This task is not open right now.");
    }
    if (dataWork.isData(task)) throw new AppError(400, "This task is done item by item in the app's work player. Open it from the task page.");
    if (task.creative && task.creative.template === creativeRules.KEY) throw new AppError(400, "Send your entry from the brief's page.");
    if (task.ugc && task.ugc.template === ugcRules.KEY) throw new AppError(400, "Apply from the campaign's page. UGC creators are hired by the employer.");
    if (politicalRules.isPolitical(task.category)) {
      if (!(user.political_consent && user.political_consent.on)) throw new AppError(403, "Turn on political jobs in Settings first. Nobody else sees that you did.");
      const w = politicalRules.windowState(task.political && task.political.election && task.political.election.date);
      if (!w.ok) throw new AppError(400, w.reason);
    }

    pacing.assertRunning(task);
    await this._checkBundleStep(task, user);
    const wf = task.workflow || workflows.defaultFor(task.category);
    await this._checkRequirements(task, wf, user);

    // Repeatable tasks (from the workflow; legacy: special tasks and App
    // Download) can be done more than once by the same worker, each attempt
    // its own taskProof, but only one open attempt at a time, so a single
    // worker can't grab every slot.
    const isMultiSubmitTask = workflows.isSpecial(task.category) ||
      (task.exceptions && task.exceptions.repeat === "approved") ||
      Boolean(task.bank && task.bank.template === bankTemplate.KEY);

    let taskProof = await taskProofModel
      .findOne({ task_id, user_id })
      .sort({ createdAt: -1 });

    // Bank account opening: entries already sent wait for the bank's report,
    // which can take days, so they don't block the next customer. Only an
    // entry not yet sent counts as open, and at most 50 may wait at once.
    const isBank = task.bank && task.bank.template === bankTemplate.KEY;
    // Special Tasks work the same way: entries already sent wait for review
    // and never block the next one; only an entry not yet sent is open.
    const entriesMode = isBank || specialRules.isSpecial(task.category);
    const hasOpenAttempt = entriesMode
      ? Boolean(await taskProofModel.findOne({ task_id, user_id, submission_progress: "STARTED", approval_status: { $in: ["pending", "resubmit"] } }).select("_id"))
      : taskProof && ["pending", "resubmit"].includes(taskProof.approval_status);
    if (!isBank && entriesMode && !hasOpenAttempt) await this._specialRoom(task, user_id, 1);
    if (isBank && !hasOpenAttempt) {
      const waiting = await taskProofModel.countDocuments({ task_id, user_id, submission_progress: "UPLOADED_PROOF", approval_status: "pending" });
      if (waiting >= BANK_MAX_WAITING) throw new AppError(400, `You have ${BANK_MAX_WAITING} entries waiting for the bank to confirm. Send more once some are confirmed.`);
    }
    if (entriesMode && hasOpenAttempt) {
      taskProof = await taskProofModel.findOne({ task_id, user_id, submission_progress: "STARTED", approval_status: { $in: ["pending", "resubmit"] } }).sort({ createdAt: -1 });
    }

    const needsNewSlot = isMultiSubmitTask ? !hasOpenAttempt : !taskProof;

    if (needsNewSlot) {
      // One of today's places first (if the employer set a daily limit).
      const releasePlace = await pacing.takePlace(this.model, task);
      // Claim a slot in one step so the campaign can never go over its max.
      const claimed = await this.model.findOneAndUpdate(
        { _id: task_id, $expr: { $lt: ["$slots.used", "$slots.max"] } },
        { $inc: { "slots.used": 1 } },
        { new: true },
      );
      if (!claimed) {
        await releasePlace();
        throw new AppError(400, "Sorry, the slot for this task is filled up, please try another.");
      }
      if (claimed.slots.used >= claimed.slots.max) {
        await this.model.findByIdAndUpdate(task_id, { completion_status: "Completed" });
      }

      // Only special tasks can be shared as a referral link. Bad, self or
      // unknown referrers are ignored so they never block a submission.
      const referred_by = task.category?.toLowerCase().includes("special")
        ? await this._resolveTaskLinkReferrer(params.referred_by, user_id)
        : null;

      try {
        const limit = Number(wf.time_limit_minutes) || 0;
        // Closed reviews: give this worker a text nobody else holds.
        let closed_review_option: string | null = null;
        if (reviewFlow.kind(task) === "Closed" && task.closed_review_options?.length) {
          const taken = await taskProofModel.distinct("closed_review_option", {
            task_id,
            approval_status: { $ne: "expired" },
          });
          closed_review_option = reviewFlow.nextOption(task.closed_review_options, taken);
          if (!closed_review_option) {
            throw new AppError(
              400,
              "Sorry, every review text for this task has been given out. Please try another task."
            );
          }
        }
        taskProof = await taskProofModel.create({
          task_id,
          user_id,
          ...(closed_review_option && { closed_review_option }),
          ...(limit > 0 && { expires_at: new Date(Date.now() + limit * 60000) }),
          ...(referred_by && { referred_by }),
        });
      } catch (err) {
        await this.model.findByIdAndUpdate(task_id, { $inc: { "slots.used": -1 } });
        throw err;
      }
      this._notifyAdvertiserTaskStarted(task, taskProof, user);
    } else if (taskProof.approval_status !== "pending" && taskProof.approval_status !== "resubmit") {
      throw new AppError(400, "You have already done this task.");
    }

    // Proof sent with the start call is a real submission: it goes through
    // the same checks as any submission (workflow fields, one-use details,
    // time limit) and is marked as sent, so it reaches review and payment.
    if ((src || (Array.isArray(params.link_proofs) && params.link_proofs.length)) && taskProof.submission_progress === "STARTED") {
      taskProof = await taskProofService.update({
        id: taskProof._id,
        src,
        ...(Array.isArray(params?.link_proofs) && { link_proofs: params.link_proofs }),
        ...(typeof params?.account_number !== "undefined" && { account_number: params.account_number }),
        ...(typeof params?.account_name !== "undefined" && { account_name: params.account_name }),
        ...(typeof params?.amount_deposited !== "undefined" && { amount_deposited: params.amount_deposited }),
        user: { _id: user_id, type: "User" },
      });
    } else if (src && taskProof.approval_status === "resubmit") {
      taskProof = await taskProofModel.findByIdAndUpdate(
        taskProof._id,
        {
          $set: {
            src,
            submission_progress: "UPLOADED_PROOF",
            approval_status: "pending",
            advertiser_approval_status: "pending",
            submitted_at: new Date(),
          },
          $unset: {
            rejection_reason: "",
            advertiser_rejection_reason: "",
            admin_rejection_reason: "",
          },
        },
        { new: true },
      );
    }

    // Closed reviews: the text this worker was given.
    const closed_review_option =
      reviewFlow.kind(task) === "Closed" ? await this._reviewTextFor(task, taskProof) : null;

    const business = businessRules.isBusiness(task.category) && task.business ? (task.business.toObject ? task.business.toObject() : task.business) : null;
    const out = taskProof.toObject ? taskProof.toObject() : taskProof;
    return { ...out, ...(closed_review_option && { closed_review_option: reviewFlow.textForWorker(closed_review_option) }), ...(business && { business }) };
  });

  /* ---------------- Special Tasks: many entries per worker ---------------- */

  _specialCfg = (task: any) => {
    if (task.special && Array.isArray(task.special.entry_fields)) return task.special;
    const wf = task.workflow || workflows.defaultFor(task.category);
    const fields = (wf && Array.isArray(wf.proof) && wf.proof.length ? wf.proof : specialRules.DEFAULT_FIELDS)
      .map((f: any) => ({ key: f.key, label: f.label, type: specialRules.FIELD_TYPES.includes(f.type) ? f.type : "text", required: f.required !== false, ...(f.options && { options: f.options }) }));
    return { template: specialRules.KEY, entry_fields: fields, max_per_batch: 20, max_per_worker: 0, max_per_day: 0, share_link: true };
  };

  _specialRoom = async (task: any, user_id: any, n: number) => {
    const cfg = this._specialCfg(task);
    const live = { task_id: task._id, user_id, approval_status: { $ne: "expired" } };
    let left = Infinity;
    if (cfg.max_per_worker > 0) {
      const done = await taskProofModel.countDocuments(live);
      left = Math.min(left, cfg.max_per_worker - done);
      if (done + n > cfg.max_per_worker) throw new AppError(400, `You can send up to ${cfg.max_per_worker} entries on this task${done ? `; you've sent ${done}` : ""}.${cfg.max_per_worker - done > 0 ? ` Send ${cfg.max_per_worker - done} or fewer.` : ""}`);
    }
    if (cfg.max_per_day > 0) {
      const since = new Date(`${pacing.lagosDay(new Date())}T00:00:00+01:00`);
      const today = await taskProofModel.countDocuments({ ...live, createdAt: { $gte: since } });
      left = Math.min(left, cfg.max_per_day - today);
      if (today + n > cfg.max_per_day) throw new AppError(400, `You can send up to ${cfg.max_per_day} entries a day on this task${today ? `; you've sent ${today} today` : ""}.${cfg.max_per_day - today > 0 ? ` Send ${cfg.max_per_day - today} or fewer.` : " Come back tomorrow."}`);
    }
    return left;
  };

  submitEntries = asyncLibWrapper(async ({ task_id, user_id, entries }: any) => {
    if (!mongoose.isValidObjectId(task_id)) throw new AppError(404, "Task not found.");
    const task = await this.model.findById(task_id);
    if (!task || task.is_archived) throw new AppError(404, "Task not found.");
    if (!specialRules.isSpecial(task.category)) throw new AppError(400, "Only Special Tasks take several entries at once.");
    if (task.bank && task.bank.template === bankTemplate.KEY) throw new AppError(400, "Account opening entries are sent one customer at a time.");
    if (task.admin_approval_status !== "approved" || task.status === false || task.closed_at) throw new AppError(400, "This task isn't taking entries now.");
    const user = await userModel.findById(user_id);
    if (!user) throw new AppError(404, "User not found.");
    pacing.assertRunning(task);
    const wf = task.workflow || workflows.defaultFor(task.category);
    await this._checkRequirements(task, wf, user);
    const cfg = this._specialCfg(task);

    const list = Array.isArray(entries) ? entries : [];
    if (!list.length) throw new AppError(400, "Add at least one entry.");
    if (list.length > cfg.max_per_batch) throw new AppError(400, `Send up to ${cfg.max_per_batch} entries at a time. You can send more straight after.`);
    const values = list.map((e: any) => specialRules.tidyValues(cfg, (e && (e.values || e.fields || e)) || {}));
    values.forEach((v: any, i: number) => { const bad = specialRules.entryProblem(cfg, v); if (bad) throw new AppError(400, `Entry ${i + 1}: ${bad}`); });
    const keys = values.map((v: any) => require("crypto").createHash("sha256").update(specialRules.fingerprint(cfg, v)).digest("hex").slice(0, 32));
    keys.forEach((k: string, i: number) => { const j = keys.indexOf(k); if (j !== i) throw new AppError(400, `Entry ${i + 1} is the same as entry ${j + 1}. Each entry must be a different customer or proof.`); });
    const before = await taskProofModel.find({ task_id, user_id, entry_key: { $in: keys }, approval_status: { $nin: ["expired", "rejected"] } }).select("entry_key entry_no").lean();
    if (before.length) {
      const i = keys.indexOf(before[0].entry_key);
      throw new AppError(400, `Entry ${i + 1} is the same as your entry #${before[0].entry_no || "sent before"}. Each entry must be a different customer or proof.`);
    }
    await this._specialRoom(task, user_id, values.length);

    const open = await taskProofModel.findOne({ task_id, user_id, submission_progress: "STARTED", approval_status: "pending" }).sort({ createdAt: -1 });
    const need = values.length - (open ? 1 : 0);
    const releases: any[] = [];
    let claimedN = 0;
    try {
      for (let k = 0; k < need; k++) releases.push(await pacing.takePlace(this.model, task));
      if (need > 0) {
        const claimed = await this.model.findOneAndUpdate(
          { _id: task_id, $expr: { $lte: [{ $add: ["$slots.used", need] }, "$slots.max"] } },
          { $inc: { "slots.used": need } },
          { new: true },
        );
        if (!claimed) {
          const t = await this.model.findById(task_id).select("slots").lean();
          const left = Math.max(0, ((t && t.slots && t.slots.max) || 0) - ((t && t.slots && t.slots.used) || 0)) + (open ? 1 : 0);
          throw new AppError(400, left > 0 ? `Only ${left} ${left === 1 ? "place is" : "places are"} left on this task. Send ${left} ${left === 1 ? "entry" : "entries"} or fewer.` : "This task is full. Please try another.");
        }
        claimedN = need;
        if (claimed.slots.used >= claimed.slots.max) await this.model.findByIdAndUpdate(task_id, { completion_status: "Completed" });
      }
    } catch (err) {
      for (const r of releases) { try { await r(); } catch { /* best effort */ } }
      throw err;
    }

    const batch_id = `BAT-${require("crypto").randomBytes(4).toString("hex").toUpperCase()}`;
    const count = await taskProofModel.countDocuments({ task_id, user_id, entry_no: { $ne: null } });
    const docs: any[] = [];
    if (open) { await taskProofModel.updateOne({ _id: open._id }, { $set: { batch_id, entry_key: keys[0], entry_no: count + 1 } }); docs.push(open._id); }
    const fresh = claimedN ? await taskProofModel.insertMany(values.slice(open ? 1 : 0).map((_: any, k: number) => ({ task_id, user_id, batch_id, entry_key: keys[(open ? 1 : 0) + k], entry_no: count + (open ? 1 : 0) + k + 1 }))) : [];
    fresh.forEach((d: any) => docs.push(d._id));

    const sent: any[] = [];
    const failed: any[] = [];
    for (let i = 0; i < docs.length; i++) {
      try {
        await taskProofService.update({ id: docs[i], src: values[i], user: { _id: user_id, type: "User" } });
        sent.push({ index: i, id: docs[i], entry_no: count + i + 1 });
      } catch (err: any) {
        failed.push({ index: i, error: err.message });
        await taskProofModel.updateOne({ _id: docs[i] }, { $set: { approval_status: "expired", given_up_at: new Date() } });
        await this.model.findOneAndUpdate({ _id: task_id, "slots.used": { $gt: 0 } }, { $inc: { "slots.used": -1 }, $set: { completion_status: "Active" } });
      }
    }
    if (sent.length) this._notifyAdvertiserTaskStarted(task, { _id: docs[0], batch_id }, user);
    return { batch_id, sent: sent.length, failed, entries: sent };
  });

  myEntries = asyncLibWrapper(async ({ task_id, user_id }: any) => {
    if (!mongoose.isValidObjectId(task_id)) throw new AppError(404, "Task not found.");
    const task = await this.model.findById(task_id).select("category special workflow slots reward bank").lean();
    if (!task || !specialRules.isSpecial(task.category)) throw new AppError(404, "Task not found.");
    const cfg = this._specialCfg(task);
    const rows = await taskProofModel.find({ task_id, user_id, approval_status: { $ne: "expired" } }).sort({ createdAt: -1 }).limit(500)
      .select("entry_no batch_id approval_status submission_progress src advertiser_rejection_reason admin_rejection_reason createdAt").lean();
    const per = Number((task.reward && task.reward.amount_per_worker) || 0);
    const by = (st: string) => rows.filter((r: any) => r.approval_status === st && r.submission_progress === "UPLOADED_PROOF").length;
    let room: number | null = null;
    try { room = await this._specialRoom(task, user_id, 0); } catch { room = 0; }
    const placesLeft = Math.max(0, ((task.slots && task.slots.max) || 0) - ((task.slots && task.slots.used) || 0));
    return {
      settings: { entry_fields: cfg.entry_fields, max_per_batch: cfg.max_per_batch, max_per_worker: cfg.max_per_worker, max_per_day: cfg.max_per_day, share_link: cfg.share_link, note: cfg.note || "" },
      totals: { sent: rows.filter((r: any) => r.submission_progress === "UPLOADED_PROOF").length, approved: by("approved"), waiting: by("pending"), rejected: by("rejected"), resubmit: rows.filter((r: any) => r.approval_status === "resubmit").length, earned: pricing.round2(by("approved") * per) },
      can_send: Math.max(0, Math.min(cfg.max_per_batch, placesLeft, room === Infinity ? placesLeft : (room || 0))),
      entries: rows.map((r: any) => ({ id: r._id, entry_no: r.entry_no, batch_id: r.batch_id, status: r.submission_progress === "STARTED" && r.approval_status !== "resubmit" ? "not sent" : r.approval_status, values: r.src && typeof r.src === "object" && !Array.isArray(r.src) ? r.src : {}, reason: r.advertiser_rejection_reason || r.admin_rejection_reason || null, sent_at: r.createdAt })),
    };
  });

  specialEntries = asyncLibWrapper(async ({ task_id, status }: any) => {
    if (!mongoose.isValidObjectId(task_id)) throw new AppError(404, "Task not found.");
    const task = await this.model.findById(task_id).select("title category special workflow slots reward").lean();
    if (!task || !specialRules.isSpecial(task.category)) throw new AppError(404, "Task not found.");
    const q: Record<string, any> = { task_id, approval_status: { $ne: "expired" }, $or: SUBMITTED_PROOF_OR };
    if (["pending", "approved", "rejected", "resubmit"].includes(status)) q.approval_status = status;
    const rows = await taskProofModel.find(q).sort({ createdAt: -1 }).limit(2000)
      .select("user_id entry_no batch_id approval_status src advertiser_rejection_reason createdAt flags entry_key payout_held payout_release_at payout_stopped").populate("user_id", "first_name last_name username email").lean();
    const extra = await this._entryRiskFlags(rows);
    const workers = new Map<string, any>();
    for (const r of rows) {
      const u = r.user_id || {};
      const k = String(u._id || r.user_id);
      if (!workers.has(k)) workers.set(k, { user_id: k, name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || "Worker", email: u.email || null, pending: 0, approved: 0, rejected: 0, resubmit: 0, batches: new Set(), entries: [] });
      const w = workers.get(k);
      w[r.approval_status] = (w[r.approval_status] || 0) + 1;
      if (r.batch_id) w.batches.add(r.batch_id);
      w.entries.push({ id: r._id, entry_no: r.entry_no, batch_id: r.batch_id, status: r.approval_status, values: r.src && typeof r.src === "object" && !Array.isArray(r.src) ? r.src : {}, flags: [...new Set([...(r.flags || []), ...(extra.get(String(r._id)) || [])])], payout: r.payout_held ? { held: true, release_at: r.payout_release_at } : r.payout_stopped && r.payout_stopped.at ? { stopped: true, reason: r.payout_stopped.reason } : null, reason: r.advertiser_rejection_reason || null, sent_at: r.createdAt });
    }
    const per = Number((task.reward && task.reward.amount_per_worker) || 0);
    const list = [...workers.values()].map((w) => ({ ...w, batches: w.batches.size, earned: pricing.round2(w.approved * per) })).sort((a, b) => b.pending - a.pending || b.entries.length - a.entries.length);
    return {
      task: { id: task._id, title: task.title, per_entry: per, places: task.slots, entry_fields: this._specialCfg(task).entry_fields },
      totals: { workers: list.length, entries: rows.length, pending: rows.filter((r: any) => r.approval_status === "pending").length, approved: rows.filter((r: any) => r.approval_status === "approved").length, rejected: rows.filter((r: any) => r.approval_status === "rejected").length },
      workers: list,
    };
  });

  _entryRiskFlags = async (rows: any[]) => {
    const out = new Map<string, string[]>();
    const add = (id: any, label: string) => { const k = String(id); const f = out.get(k) || []; if (!f.includes(label)) f.push(label); out.set(k, f); };
    const uid = (r: any) => String((r.user_id && r.user_id._id) || r.user_id);
    const byKey = new Map<string, any[]>();
    for (const r of rows) if (r.entry_key) { const l = byKey.get(r.entry_key) || []; l.push(r); byKey.set(r.entry_key, l); }
    for (const l of byKey.values()) {
      if (new Set(l.map(uid)).size > 1) for (const r of l) add(r._id, "Same customer as another worker's entry");
    }
    const limit = spendRules.get().fast_entries;
    const byUser = new Map<string, any[]>();
    for (const r of rows) { const l = byUser.get(uid(r)) || []; l.push(r); byUser.set(uid(r), l); }
    for (const l of byUser.values()) {
      if (l.length <= limit) continue;
      const t = l.map((r) => ({ r, at: new Date(r.createdAt).getTime() })).filter((x) => Number.isFinite(x.at)).sort((a, b) => a.at - b.at);
      let j = 0;
      for (let i = 0; i < t.length; i++) {
        while (t[i].at - t[j].at > 600000) j++;
        if (i - j + 1 > limit) for (let k = j; k <= i; k++) add(t[k].r._id, `More than ${limit} entries in 10 minutes`);
      }
    }
    try {
      const { urlsIn } = require("./proofChecks");
      const { proofImageModel } = require("../models");
      const byUrl = new Map<string, any>();
      for (const r of rows) for (const u of urlsIn(r.src)) byUrl.set(u, r._id);
      const urls = [...byUrl.keys()];
      if (urls.length && proofImageModel) {
        const mine = await proofImageModel.find({ url: { $in: urls } }).select("url sha256").lean();
        const shas = [...new Set((mine || []).map((m: any) => m.sha256).filter(Boolean))];
        if (shas.length) {
          const elsewhere = await proofImageModel.find({ sha256: { $in: shas }, url: { $nin: urls } }).select("sha256").lean();
          const hit = new Set((elsewhere || []).map((e: any) => e.sha256));
          for (const m of mine || []) if (hit.has(m.sha256)) add(byUrl.get(m.url), "Screenshot reused from another upload");
        }
      }
    } catch (err) { logger.error(err); }
    return out;
  };

  decideEntries = asyncLibWrapper(async ({ task_id, ids, decision, reason, admin_id }: any) => {
    if (!["approved", "rejected", "resubmit"].includes(decision)) throw new AppError(400, "Choose approve, reject or send back.");
    if (decision !== "approved" && !String(reason || "").trim()) throw new AppError(400, "Give the worker a reason.");
    const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((x) => mongoose.isValidObjectId(x)).slice(0, 500);
    if (!list.length) throw new AppError(400, "Choose the entries.");
    const task = await this.model.findById(task_id).select("category").lean();
    if (!task || !specialRules.isSpecial(task.category)) throw new AppError(404, "Task not found.");
    const mine = await taskProofModel.find({ _id: { $in: list }, task_id }).select("_id").lean();
    const ok: any[] = [];
    const failed: any[] = [];
    for (const m of mine) {
      try {
        await taskProofService.update({ id: m._id, approval_status: decision, ...(decision !== "approved" && { rejection_reason: String(reason).trim().slice(0, 500) }), user: { _id: admin_id, type: "system" } });
        ok.push(m._id);
      } catch (err: any) { failed.push({ id: m._id, error: err.message }); }
    }
    return { decided: ok.length, failed, not_found: list.length - mine.length };
  });

  giveUpStart = asyncLibWrapper(async ({ proof_id, user_id }: any) => {
    const claimed = await taskProofModel.findOneAndUpdate(
      { _id: proof_id, user_id, submission_progress: "STARTED", approval_status: { $in: ["pending", "resubmit"] } },
      { $set: { approval_status: "expired", given_up_at: new Date() } },
    );
    if (!claimed) throw new AppError(400, "Only a task you started and haven't sent can be given up.");
    await this.model.findOneAndUpdate(
      { _id: claimed.task_id, "slots.used": { $gt: 0 } },
      { $inc: { "slots.used": -1 }, $set: { completion_status: "Active" } },
    );
    return { released: true, task_id: claimed.task_id };
  });

  /**
   * What a worker needs before starting: the task open to their country, a
   * verified ID where the workflow asks for one, and a minimum approval rate.
   */
  _checkRequirements = async (task, wf, user) => {
    if (task.advertiser_id) await trust.assertCanWork(task, user._id);
    await screening.assertPassed(task, user._id);
    if (!workflows.openToCountry(task, user.country)) {
      throw new AppError(403, "This task isn't open in your country.");
    }
    const req = wf.requirements || {};
    if (req.kyc && !(user.kyc && (user.kyc.is_approved || user.kyc.status === "approved"))) {
      throw new AppError(403, "Verify your ID before starting this task.");
    }
    const minRate = Number(req.min_approval_rate) || 0;
    if (minRate > 0) {
      const [row] = await taskProofModel.aggregate([
        { $match: { user_id: new mongoose.Types.ObjectId(String(user._id)), approval_status: { $in: ["approved", "rejected"] } } },
        { $group: { _id: null, done: { $sum: 1 }, ok: { $sum: { $cond: [{ $eq: ["$approval_status", "approved"] }, 1, 0] } } } },
      ]);
      // New workers get a chance: the rule applies after 5 reviewed tasks.
      if (row && row.done >= 5 && (row.ok / row.done) * 100 < minRate) {
        throw new AppError(403, `This task needs an approval rate of ${minRate}% or more.`);
      }
    }
    if (req.qualification) {
      const passed = Array.isArray(user.qualifications) && user.qualifications.includes(task.category);
      if (!passed) throw new AppError(403, "Pass the qualification test for this work type first.");
    }
  };

  /**
   * Starts whose time ran out free their slot for other workers. Runs on a
   * schedule. A slot is only given back once: the status change is atomic.
   */
  releaseExpiredStarts = asyncLibWrapper(async () => {
    const stale = await taskProofModel
      .find({ submission_progress: "STARTED", approval_status: { $in: ["pending", "resubmit"] }, expires_at: { $ne: null, $lte: new Date() } })
      .select("_id task_id")
      .limit(2000);
    let released = 0;
    for (const p of stale) {
      const claimed = await taskProofModel.findOneAndUpdate(
        { _id: p._id, submission_progress: "STARTED", approval_status: { $in: ["pending", "resubmit"] } },
        { $set: { approval_status: "expired" } },
      );
      if (!claimed) continue;
      await this.model.findOneAndUpdate(
        { _id: p.task_id, "slots.used": { $gt: 0 } },
        { $inc: { "slots.used": -1 }, $set: { completion_status: "Active" } },
      );
      released++;
    }
    return { released };
  });

  /**
   * Automatic review: submissions on campaigns whose workflow review is
   * "Auto" are approved soon after they arrive, except a fixed share kept for
   * the employer to spot-check. Runs on a schedule.
   */
  autoReview = asyncLibWrapper(async ({ minAgeMinutes = 10 } = {}) => {
    const tasks = await this.model
      .find({ is_archived: false, admin_approval_status: "approved", "workflow.review": "Auto" })
      .select("_id workflow");
    const cutoff = new Date(Date.now() - minAgeMinutes * 60000);
    let approved = 0;
    let spot = 0;
    const failed = [];
    for (const task of tasks) {
      const proofs = await taskProofModel.find({
        task_id: task._id,
        approval_status: "pending",
        spot_check: { $ne: true },
        review_lock: null,
        $and: [
          { $or: SUBMITTED_PROOF_OR },
          { $or: [{ date_submitted: { $lte: cutoff } }, { date_submitted: null, updatedAt: { $lte: cutoff } }] },
        ],
      });
      for (const proof of proofs) {
        if (workflows.isSpotChecked(proof._id, task.workflow.spot_pct)) {
          await taskProofModel.updateOne({ _id: proof._id }, { $set: { spot_check: true } });
          spot++;
          continue;
        }
        const others = await taskProofModel.find({ task_id: task._id, $or: SUBMITTED_PROOF_OR, approval_status: { $in: ["approved", "pending", "resubmit"] } }).select("_id user_id src").lean();
        const imgFlags = await proofChecks.imageFlags([proof, ...others.filter((o) => String(o._id) !== String(proof._id))]);
        const aiFlag = proof.ai_check && proof.ai_check.seen === false && proof.ai_check.note;
        if ((imgFlags.get(String(proof._id)) || []).length || aiFlag || (proof.ai_check && proof.ai_check.status === "queued")) {
          await taskProofModel.updateOne({ _id: proof._id }, { $set: { spot_check: true } });
          spot++;
          continue;
        }
        if (workflows.missingProof(task.workflow, proof.src).length) {
          await taskProofModel.updateOne({ _id: proof._id }, { $set: { spot_check: true } });
          spot++;
          continue;
        }
        try {
          await taskProofService.update({ id: proof._id, approval_status: "approved", user: { type: "system" } });
          approved++;
        } catch (err) {
          logger.error(err);
          failed.push(proof._id);
        }
      }
    }
    return { approved, spot_checked: spot, failed };
  });

  /**
   * Employer approvals inbox: every campaign with work waiting, oldest first,
   * split into clean submissions and flagged ones (with reasons).
   */
  pendingSummary = asyncLibWrapper(async ({ advertiser_id, task_id = null, include_items = false }) => {
    const owned = await this.model
      .find({ advertiser_id, is_archived: false, ...(task_id && { _id: task_id }) })
      .select("_id title category reward.amount_per_worker workflow approval political.poll")
      .lean();
    if (!owned.length) return [];
    const platformDays = await trust.deadlineDays();
    const ids = owned.map((t) => t._id);
    const pending = await taskProofModel
      .find({ task_id: { $in: ids }, approval_status: "pending", $or: SUBMITTED_PROOF_OR, review_lock: null })
      .select("_id task_id user_id src account_number date_submitted createdAt spot_check ai_check")
      .sort({ date_submitted: 1 })
      .lean();
    if (!pending.length) return [];
    const withWork = [...new Set(pending.map((p) => String(p.task_id)))];
    // Compare against everything already sent on the same campaigns.
    const others = await taskProofModel
      .find({ task_id: { $in: withWork }, $or: SUBMITTED_PROOF_OR, approval_status: { $in: ["approved", "pending", "resubmit"] } })
      .select("_id task_id user_id src account_number")
      .lean();
    const out = [];
    for (const t of owned.filter((x) => withWork.includes(String(x._id)))) {
      const mine = pending.filter((p) => String(p.task_id) === String(t._id));
      const pool = [...mine, ...others.filter((o) => String(o.task_id) === String(t._id) && !mine.some((m) => String(m._id) === String(o._id)))];
      const flags = flagSubmissions(pool);
      // Same or look-alike screenshots, and the AI username check.
      const imgFlags = await proofChecks.imageFlags(pool);
      const ratings = await require("./ratings").workerAverages(mine.map((p) => p.user_id));
      const items = mine.map((p) => {
        const f = [...(flags.get(String(p._id)) || []), ...(imgFlags.get(String(p._id)) || [])];
        if (p.ai_check && p.ai_check.note && p.ai_check.seen === false) f.push(p.ai_check.note);
        return { ...p, flags: [...new Set(f)], worker_rating: ratings.get(String(p.user_id)) || null };
      });
      const clean = items.filter((i) => !i.flags.length);
      // Political jobs: area and distance only; poll answers never (totals only).
      const shown = politicalRules.forEmployer(t, items);
      out.push({
        task_id: t._id,
        title: t.title,
        category: t.category,
        amount_per_worker: t.reward && t.reward.amount_per_worker,
        pending: items.length,
        clean: clean.length,
        flagged: items.length - clean.length,
        oldest: items[0] && (items[0].date_submitted || items[0].createdAt),
        // When the oldest waiting submission is approved automatically.
        ...(t.workflow?.review !== "Platform" && items[0] && {
          review_days: trust.deadlineFor(t, platformDays),
          auto_approve_at: new Date(new Date(items[0].date_submitted || items[0].createdAt).getTime() + trust.deadlineFor(t, platformDays) * 86400000),
        }),
        ...(include_items && { items: shown }),
      });
    }
    return out.sort((a, b) => new Date(a.oldest).getTime() - new Date(b.oldest).getTime());
  });

  /** Approve every clean submission of one campaign, in batches. Flagged ones stay waiting. */
  approveClean = asyncLibWrapper(async ({ advertiser_id, task_id }, req = null) => {
    const [summary] = await this.pendingSummary({ advertiser_id, task_id, include_items: true });
    if (!summary || !summary.clean) throw new AppError(400, "There is no clean work waiting on this campaign.");
    const ids = summary.items.filter((i) => !i.flags.length).map((i) => String(i._id));
    let approved = 0;
    let paid = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const r = await taskProofService.bulkAdvertiserApprove({ task_proof_ids: ids.slice(i, i + 200), advertiser_id }, req);
      approved += (r && r.approved_count) || 0;
      paid += (r && r.total_paid) || 0;
    }
    return { approved, paid, flagged_left: summary.flagged };
  });

  /** Admin: approve or decline an employer's request for repeats or repeated details. */
  decideException = asyncLibWrapper(async ({ id, kind, decision, admin }) => {
    if (!["repeat", "reuse"].includes(kind)) throw new AppError(400, "Kind must be repeat or reuse.");
    if (!["approved", "declined"].includes(decision)) throw new AppError(400, "Decision must be approved or declined.");
    const task = await this.model.findById(id);
    if (!task) throw new AppError(404, "Record not found.");
    if (workflows.isSpecial(task.category)) throw new AppError(400, "Special Tasks already allow this.");
    const set = { [`exceptions.${kind}`]: decision };
    if (kind === "repeat") set["workflow.repeat"] = decision === "approved" ? "multi" : "once";
    const updated = await this.model.findByIdAndUpdate(id, { $set: set }, { new: true });
    // TODO: tell the employer once a notification template exists for this.
    logger.info(`Exception ${kind} ${decision} on task ${id} by admin ${admin}`);
    return updated;
  });

  resubmit = asyncLibWrapper(async (params) => {
    const { task_id, user_id, src } = params;

    if (!task_id || !user_id || (!src && !(Array.isArray(params.link_proofs) && params.link_proofs.length))) {
      throw new AppError(400, "Please enter relevant parameters.");
    }

    // Check if user has a taskProof with resubmit status
    const taskProof = await taskProofModel.findOne({
      task_id,
      user_id,
      approval_status: "resubmit",
    });

    if (!taskProof) {
      throw new AppError(404, "No resubmit task found for this user.");
    }

    // The fixed proof goes through the same checks as a first submission
    // (workflow fields, one screenshot per link, time limit, one-use details).
    // A worker sent back to fix may already be at UPLOADED_PROOF on older data.
    if (taskProof.submission_progress !== "STARTED") {
      await taskProofModel.updateOne({ _id: taskProof._id }, { $set: { submission_progress: "STARTED" } });
    }
    await taskProofService.update({ id: taskProof._id, src, link_proofs: params.link_proofs, user: { _id: user_id, type: "User" } });
    const updated_proof = await taskProofModel.findByIdAndUpdate(
      taskProof._id,
      { $set: { advertiser_approval_status: "pending", advertiser_approval_date: null } },
      { new: true },
    );

    if (!updated_proof) {
      throw new AppError(
        500,
        "Unable to resubmit task at this time, please try again later.",
      );
    }

    // // Notify advertiser of resubmission
    const task = await this.model.findById(task_id);
    const user = await userModel.findById(user_id);
    const advertiser = await advertiserModel.findById(task.advertiser_id);

    if (advertiser && user && task) {
      notificationService.notify(
        "task_resubmitted",
        {
          email: advertiser.email,
          advertiser_id: advertiser._id,
          type: "SINGLE",
        },
        { email: true, inapp: true },
        {
          task_title: task.title,
          user_name: `${user.first_name} ${user.last_name}`,
          user_email: user.email,
          reward_amount: task.reward.amount_per_worker || task.reward.amount,
          advertiser_name: `${advertiser.first_name} ${advertiser.last_name}`,
          frontend_url: process.env.FRONTEND_URL,
          task_id: task._id,
        },
      );
    }

    return updated_proof;
  });

  getUserTasks = asyncLibWrapper(async (params) => {
    const { user_id, type, pageNo = 1, search } = params;
    const limitNo = params.limitNo ?? (type === "available" ? 50 : 10);

    let pipeline = [];

    if (type === "available") {
      const visibility = await trust.visibilityFilter(user_id);
      const pacingFilter = pacing.listFilter ? pacing.listFilter() : {};
      pipeline = [
        {
          $match: {
            status: true,
            completion_status: "Active",
            admin_approval_status: "approved",
            is_archived: { $ne: true },
            closed_at: null,
            ...visibility,
            ...pacingFilter,
          },
        },
        {
          $lookup: {
            from: "taskproofs",
            let: { taskId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ["$task_id", "$$taskId"] },
                      {
                        $eq: [
                          "$user_id",
                          new mongoose.Types.ObjectId(`${user_id}`),
                        ],
                      },
                    ],
                  },
                },
              },
            ],
            as: "userProof",
          },
        },
        {
          $match: {
            $or: [
              { userProof: { $size: 0 } },
              { category: { $regex: /Special|Bank Account Opening|FMCG/i } },
            ],
          },
        },
      ];
    } else if (type === "ongoing") {
      pipeline = [
        {
          $lookup: {
            from: "taskproofs",
            let: { taskId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ["$task_id", "$$taskId"] },
                      {
                        $eq: ["$user_id", new mongoose.Types.ObjectId(user_id)],
                      },
                      { $in: ["$approval_status", ["pending", "resubmit"]] },
                    ],
                  },
                },
              },
            ],
            as: "userProof",
          },
        },
        {
          $match: {
            userProof: { $ne: [] },
          },
        },
        {
          $addFields: {
            approval_status: {
              $arrayElemAt: ["$userProof.approval_status", 0],
            },
            advertiser_rejection_reason: {
              $arrayElemAt: ["$userProof.advertiser_rejection_reason", 0],
            },
            proof_id: { $arrayElemAt: ["$userProof._id", 0] },
            appeal_status: { $arrayElemAt: ["$userProof.appeal.status", 0] },
            bonus_total: { $arrayElemAt: ["$userProof.bonus_total", 0] },
            auto_approved_overdue: { $arrayElemAt: ["$userProof.auto_approved_overdue", 0] },
          },
        },
      ];
    } else if (type === "completed") {
      pipeline = [
        {
          $lookup: {
            from: "taskproofs",
            let: { taskId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: ["$task_id", "$$taskId"] },
                      {
                        $eq: ["$user_id", new mongoose.Types.ObjectId(user_id)],
                      },
                      { $in: ["$approval_status", ["approved", "rejected"]] },
                    ],
                  },
                },
              },
            ],
            as: "userProof",
          },
        },
        {
          $match: {
            userProof: { $ne: [] },
          },
        },
        {
          $addFields: {
            approval_status: {
              $arrayElemAt: ["$userProof.approval_status", 0],
            },
            advertiser_rejection_reason: {
              $arrayElemAt: ["$userProof.advertiser_rejection_reason", 0],
            },
            proof_id: { $arrayElemAt: ["$userProof._id", 0] },
            appeal_status: { $arrayElemAt: ["$userProof.appeal.status", 0] },
            bonus_total: { $arrayElemAt: ["$userProof.bonus_total", 0] },
            auto_approved_overdue: { $arrayElemAt: ["$userProof.auto_approved_overdue", 0] },
          },
        },
      ];
    } else {
      throw new AppError(
        400,
        "Invalid task type. Use: available, ongoing, or completed",
      );
    }

    pipeline.push(
      {
        $sort: { createdAt: -1 },
      },
      {
        $project: {
          title: 1,
          description: 1,
          status: 1,
          instructions: 1,
          category: 1,
          sub_category: 1,
          review_type: 1,
          "reward.currency": 1,
          "reward.amount": 1,
          // What one worker earns; the card showed the whole budget before.
          "reward.amount_per_worker": 1,
          "slots.max": 1,
          "slots.used": 1,
          task_site: 1,
          links: 1,
          createdAt: 1,
          updatedAt: 1,
          "approval.mode": 1,
          proof_id: 1,
          appeal_status: 1,
          bonus_total: 1,
          auto_approved_overdue: 1,
          attachment: 1,
          min_duration: 1,
          complexity_rating: 1,
          approval_status: 1,
          advertiser_rejection_reason: 1,
        },
      },
    );

    if (search) {
      const searchRegex = new RegExp(helpers.escapeRegex(search), "i");
      pipeline.push({
        $match: {
          $or: [
            { title: searchRegex },
            { category: searchRegex },
            { sub_category: searchRegex },
          ],
        },
      });
    }

    const result = await this.model.aggregate([
      ...pipeline,
      ...helpers.buildPaginationStages(pageNo, limitNo),
    ]);

    const out = result[0];
    // Reviews: the kind, the steps workers see, and for closed reviews where
    // each review stands and whether reviews and workers match.
    if (out.category === "Review") {
      out.review_type = reviewFlow.kind(out);
      out.workflow = { ...(out.workflow || {}), steps: reviewFlow.stepsFor(out) };
      if (out.review_type === "Closed") out.review_usage = reviewFlow.usage(out, out.submissions);
    }
    delete out.submissions;
    return out;
  });

  // You can still override other methods as needed
  _getProjectionFields(download) {
    return {
      date: download
        ? {
            $dateToString: {
              date: "$createdAt",
              format: "%d-%m-%Y %H:%M",
            },
          }
        : "$createdAt",
      title: 1,
      description: 1,
      status: 1,
      category: 1,
      reward: 1,
      slots: 1,
      task_site: 1,
      review_type: 1,
      completion_status: 1,
      closed_review_options: 1,
      attachment: 1,
      min_duration: 1,
      complexity_rating: 1,
    };
  }

  update = asyncLibWrapper(async (params, selectFields = null, req = null) => {
    require("../utils/cleanText").campaign(params);
    const { error } = this.validation.update(params);
    if (error) throw new AppError(400, error.details[0].message);

    const existingTask = await this.model.findById(params.id);
    if (!existingTask || existingTask.is_archived) throw new AppError(404, "Task not found.");

    // An employer may only change their own campaign.
    const user = params.user || {};
    if (String(existingTask.advertiser_id) !== String(user._id)) {
      throw new AppError(404, "Task not found.");
    }
    if (existingTask.closed_at) {
      throw new AppError(400, "This campaign is closed and can no longer be changed.");
    }

    const set: Record<string, unknown> = {};
    const same = (a, b) => String(a ?? "") === String(b ?? "");

    // Price and task type are fixed once the campaign is paid for.
    if (typeof params.reward?.amount_per_worker !== "undefined" &&
        Number(params.reward.amount_per_worker) !== Number(existingTask.reward.amount_per_worker)) {
      throw new AppError(400, "The amount per worker can't change after posting. Close this campaign and post a new one.");
    }
    if ((params.category && !same(params.category, existingTask.category)) ||
        (params.sub_category && !same(params.sub_category, existingTask.sub_category))) {
      throw new AppError(400, "The task type can't change after posting. Close this campaign and post a new one.");
    }
    if (params.approval?.mode && !same(params.approval.mode, existingTask.approval?.mode) &&
        existingTask.admin_approval_status === "approved") {
      throw new AppError(400, "The approval mode can't change once the campaign is live.");
    }

    // Plain settings the employer may change at any time.
    if (params.status === true && existingTask.status === false) {
      if (existingTask.admin_pause && existingTask.admin_pause.by) throw new AppError(403, "DailyHustle staff paused this campaign, so only they can resume it. Contact support.");
      await require("./accountControl").assertNotOnHold("employer", existingTask.advertiser_id);
    }
    if (typeof params.status === "boolean") set.status = params.status;
    if (typeof params.approval?.num_days !== "undefined") set["approval.num_days"] = params.approval.num_days;
    if (params.approval?.mode && existingTask.admin_approval_status !== "approved") set["approval.mode"] = params.approval.mode;
    if (params.min_duration) set.min_duration = params.min_duration;
    if (params.complexity_rating) set.complexity_rating = params.complexity_rating;
    if (params.country) set.country = params.country;
    if (Array.isArray(params.countries)) {
      set.countries = [...new Set(params.countries.map((c) => String(c).trim()).filter(Boolean))].slice(0, 60);
    }
    // The workflow is fixed once the campaign is live, like the price.
    if (params.workflow) {
      if (existingTask.admin_approval_status === "approved") {
        throw new AppError(400, "The workflow can't change once the campaign is live.");
      }
      set.workflow = workflows.resolve(existingTask.category, params.workflow, { exceptions: existingTask.exceptions || {} });
      set["approval.mode"] = (set.workflow as { review?: unknown }).review;
    }

    // Links: the addresses can be corrected, but not how many there are (the
    // price was worked out per link).
    if (Array.isArray(params.links)) {
      let next: Array<{ url: string; label: string }>;
      try { next = taskLinks.clean(params.links, existingTask.category); } catch (m) { throw new AppError(400, String(m)); }
      if (next.length !== (existingTask.links || []).length) throw new AppError(400, "The number of links can't change after posting. Post a new campaign for more links.");
      if (JSON.stringify(next) !== JSON.stringify((existingTask.links || []).map((l: { url: string; label?: string }) => ({ url: l.url, label: l.label || "" })))) {
        set.links = next; params.task_site = next[0].url;
      }
    }

    // What workers read. Changing it on a live campaign sends it back for review.
    const contentKeys = ["title", "description", "instructions", "task_site", "review_type"];
    let contentChanged = false;
    for (const k of contentKeys) {
      if (typeof params[k] !== "undefined" && !same(params[k], existingTask[k])) { set[k] = params[k]; contentChanged = true; }
    }
    if (Array.isArray(params.attachment) && JSON.stringify(params.attachment) !== JSON.stringify(existingTask.attachment || [])) {
      set.attachment = params.attachment; contentChanged = true;
    }
    if (set.links) contentChanged = true;
    if (Array.isArray(params.closed_review_options)) {
      params.closed_review_options = reviewFlow.tidy(params.closed_review_options);
    }
    if (Array.isArray(params.closed_review_options) &&
        JSON.stringify(params.closed_review_options) !== JSON.stringify(existingTask.closed_review_options || [])) {
      set.closed_review_options = params.closed_review_options; contentChanged = true;
    }
    // Closed review: the number of workers must stay equal to the number of
    // reviews, so adding workers means adding the same number of reviews.
    {
      const finalKind = reviewFlow.kind({ review_type: set.review_type || existingTask.review_type });
      const nextMax = typeof params.slots?.max !== "undefined" ? Number(params.slots.max) : existingTask.slots.max;
      const touched = Boolean(set.closed_review_options || set.review_type || nextMax !== existingTask.slots.max);
      if (existingTask.category === "Review" && finalKind === "Closed" && touched) {
        const opts = set.closed_review_options || existingTask.closed_review_options || [];
        if (opts.some((o: unknown) => String(o).length > 4000)) {
          throw new AppError(400, "Each review text must be 4,000 characters or fewer.");
        }
        const bad = reviewFlow.countProblem(opts.length, nextMax);
        if (bad) throw new AppError(400, bad);
      }
      if (set.review_type && existingTask.category === "Review") {
        const steps = reviewFlow.stepsFor({ review_type: set.review_type });
        if (set.workflow && typeof set.workflow === "object") {
          set.workflow = { ...(set.workflow as Record<string, unknown>), steps };
        } else {
          set["workflow.steps"] = steps;
        }
      }
    }
    if (contentChanged && existingTask.admin_approval_status === "approved") {
      set.admin_approval_status = "pending";
    }

    // More workers: charge the extra rewards plus the platform fee, atomically.
    const newMax = typeof params.slots?.max !== "undefined" ? Number(params.slots.max) : existingTask.slots.max;
    if (newMax < existingTask.slots.max) {
      throw new AppError(400, "You can't set fewer workers than already required.");
    }
    const extra = newMax - existingTask.slots.max;
    if (extra > 0) {
      const cost = pricing.extraSlotsCost(existingTask.reward.amount_per_worker, extra, existingTask.reward.vat_rate ?? 0, pricing.feeRateOf(existingTask));
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const debited = await walletModel.findOneAndUpdate(
            { advertiser_id: existingTask.advertiser_id, balance: { $gte: cost } },
            { $inc: { balance: -cost } },
            { session },
          );
          if (!debited) throw new AppError(400, "Insufficient funds, please fund your wallet.");
          const adminWallet = await walletModel.findOne({ account: "Admin" }).session(session);
          if (!adminWallet) throw new AppError(500, "Admin wallet not found.");
          await walletModel.findByIdAndUpdate(adminWallet._id, { $inc: { balance: cost } }, { session });
          await transactionModel.create(
            [{
              reference: `TASK-SLOTS-${existingTask._id}-${Date.now()}`,
              amount: cost,
              currency: existingTask.reward.currency || "NGN",
              status: "success",
              type: "Debit",
              description: `Added ${extra} workers: ${existingTask.title}`,
              advertiser_id: existingTask.advertiser_id,
              is_task: true,
              task_id: existingTask._id,
            }],
            { session },
          );
          // Conditional on the old max so two requests can't both add slots.
          const bumped = await this.model.findOneAndUpdate(
            { _id: existingTask._id, "slots.max": existingTask.slots.max },
            { $set: { "slots.max": newMax, completion_status: "Active" }, $inc: { "reward.amount": cost } },
            { session },
          );
          if (!bumped) throw new AppError(409, "This campaign changed while you were editing. Reload and try again.");
        });
      } catch (err) {
        if (err instanceof AppError) throw err;
        logger.error(err);
        throw new AppError(500, "Failed to add workers. You were not charged.");
      } finally {
        await session.endSession();
      }
    }

    const update_query = this.model.findByIdAndUpdate(
      params.id,
      { $set: set },
      { new: true },
    );

    if (selectFields) {
      update_query.select(selectFields);
    }

    const updated = await update_query;
    if (!updated) throw new AppError(500, "Internal server error.");

    if (set.admin_approval_status === "pending") this._notifyAdminsTaskCreated(updated);

    if (req) {
      trailService.create(req, "Campaign", "UPDATE", {
        task_id: updated._id,
        task_title: updated.title,
      });
    }

    return updated;
  });

  /**
   * Employer closes a campaign and gets back the money for slots that will
   * never be paid: slots nobody took, plus submissions that were rejected.
   * Money for submissions still open (started, pending or resubmit) stays
   * reserved so those workers can still be paid. The platform fee on the
   * refunded slots is returned too. Runs once per campaign.
   */
  /**
   * Top-up: add workers to a running, filled-up or closed campaign.
   */
  topUp = asyncLibWrapper(async ({ id, advertiser_id, workers, closed_review_options, preview = false }: any) => {
    const task = await this.model.findById(id);
    if (!task || task.is_archived || String(task.advertiser_id) !== String(advertiser_id)) throw new AppError(404, "Task not found.");
    if (task.is_admin_created) throw new AppError(400, "This campaign was created by DailyHustle.");
    const paidPerUse = (task.data && task.data.template === "data_work") || (task.creative && task.creative.template === "creative") || (task.ugc && task.ugc.template === ugcRules.KEY);
    if (paidPerUse) throw new AppError(400, "This kind of campaign is paid per answer or per pick, so it can't be topped up. Post a new one instead.");
    if (task.bank && task.bank.settled_at) throw new AppError(400, "This Account Opening job is settled. Post a new one to keep going.");
    if (task.admin_approval_status === "rejected") throw new AppError(400, "This campaign was rejected. Fix it and post it again.");

    const closedReview = task.category === "Review" && reviewFlow.kind(task) === "Closed";
    const keptFilter = {
      task_id: task._id,
      $or: [
        { approval_status: { $in: ["approved", "pending", "resubmit"] } },
        { approval_status: "rejected", "appeal.status": "open" },
      ],
    };
    let keepReviews = task.closed_review_options || [];
    if (closedReview && task.closed_at) {
      const used = new Set((await taskProofModel.distinct("closed_review_option", keptFilter)).filter(Boolean));
      keepReviews = keepReviews.filter((o: any) => used.has(o));
    }
    let addReviews: string[] | null = null;
    let n = Number(workers);
    if (closedReview) {
      const have = new Set(keepReviews.map((o: any) => String(o).toLowerCase()));
      addReviews = reviewFlow.tidy(closed_review_options).filter((o: string) => !have.has(o.toLowerCase()));
      if (addReviews.some((o: string) => o.length > 4000)) throw new AppError(400, "Each review text must be 4,000 characters or fewer.");
      if (!addReviews.length) throw new AppError(400, "Add the new reviews: a closed review needs one new review for each worker you add.");
      n = addReviews.length;
    }
    if (!Number.isInteger(n) || n < 1) throw new AppError(400, "Add at least 1 worker.");
    if (n > 10000) throw new AppError(400, "Add at most 10,000 workers at a time.");

    let base = task.slots.max;
    if (task.closed_at) {
      const kept = await taskProofModel.countDocuments(keptFilter);
      base = Math.min(task.slots.max, Math.max(kept, task.bank && task.bank.by_employer ? Number(task.bank.kept_entries || 0) : 0));
      if (closedReview) base = keepReviews.length;
    }

    const per = Number(task.reward && task.reward.amount_per_worker);
    if (!Number.isFinite(per) || per <= 0) throw new AppError(400, "This campaign has no pay per worker set, so it can't be topped up. Contact support.");
    const cost = pricing.extraSlotsCost(per, n, task.reward.vat_rate ?? 0, pricing.feeRateOf(task));
    const fee = pricing.extraSlotsCost(per, n, 0, pricing.feeRateOf(task)) - per * n;
    const quote = { workers: n, per_worker: per, reward: per * n, fee: Math.round(fee * 100) / 100, vat: Math.round((cost - per * n - fee) * 100) / 100, total: cost, reopens: Boolean(task.closed_at), new_total_workers: base + n };
    if (preview) return quote;

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const debited = await walletModel.findOneAndUpdate(
          { advertiser_id: task.advertiser_id, balance: { $gte: cost } },
          { $inc: { balance: -cost } },
          { session },
        );
        if (!debited) throw new AppError(400, "Insufficient funds, please fund your wallet.");
        const adminWallet = await walletModel.findOne({ account: "Admin" }).session(session);
        if (!adminWallet) throw new AppError(500, "Admin wallet not found.");
        await walletModel.findByIdAndUpdate(adminWallet._id, { $inc: { balance: cost } }, { session });
        await transactionModel.create([{
          reference: `TASK-TOPUP-${task._id}-${Date.now()}`,
          amount: cost,
          currency: task.reward.currency || "NGN",
          status: "success",
          type: "Debit",
          description: `${task.closed_at ? "Reopened and added" : "Topped up with"} ${n} workers: ${task.title}`,
          advertiser_id: task.advertiser_id,
          is_task: true,
          task_id: task._id,
          metadata: { topup: { workers: n, per, fee: quote.fee, fee_rate: pricing.feeRateOf(task), vat: quote.vat, vat_rate: task.reward.vat_rate ?? 0, title: task.title, reopened: Boolean(task.closed_at) } },
        }], { session });
        const update: Record<string, any> = {
          $set: { "slots.max": base + n, completion_status: "Active", status: true, closed_at: null, closed_settled_at: null, last_topped_up_at: new Date() },
          $inc: { "reward.amount": cost },
        };
        if (addReviews) update.$set.closed_review_options = keepReviews.concat(addReviews);
        const bumped = await this.model.findOneAndUpdate(
          { _id: task._id, "slots.max": task.slots.max, closed_at: task.closed_at || null },
          update,
          { session },
        );
        if (!bumped) throw new AppError(409, "This campaign changed while you were topping it up. Reload and try again. You were not charged.");
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(err);
      throw new AppError(500, "Failed to top up. You were not charged.");
    } finally {
      await session.endSession();
    }
    return { ...quote, charged: cost };
  });

  closeCampaign = asyncLibWrapper(async ({ id, advertiser_id, system = false }) => {
    const task = await this.model.findById(id);
    if (!task || task.is_archived || String(task.advertiser_id) !== String(advertiser_id)) {
      throw new AppError(404, "Task not found.");
    }
    // A guaranteed brief promised workers a pick: it can't be closed with
    // entries waiting and nobody chosen (the review deadline settles it).
    if (!system && task.creative && task.creative.template === creativeRules.KEY && task.creative.guaranteed && !(task.slots.used > 0) && (task.creative.entries || 0) > 0) {
      throw new AppError(400, "You promised to choose at least one entry. Choose one, or wait for the review deadline, when one fee is shared among everyone who entered.");
    }
    if (task.is_admin_created) throw new AppError(400, "This campaign was created by DailyHustle.");
    if (task.closed_at) throw new AppError(400, "This campaign is already closed.");

    const session = await mongoose.startSession();
    let refund = 0;
    try {
      await session.withTransaction(async () => {
        // Claim the close first so it can only ever happen once.
        const claimed = await this.model.findOneAndUpdate(
          { _id: id, closed_at: null },
          { $set: { closed_at: new Date(), status: false, completion_status: "Completed" } },
          { session, new: true },
        );
        if (!claimed) throw new AppError(400, "This campaign is already closed.");

        // AI data work and creative briefs are paid per answer or per pick,
        // not through proofs: what's paid is counted in slots.used.
        const paidPerUse = (claimed.data && claimed.data.template === "data_work") || (claimed.creative && claimed.creative.template === "creative") || (claimed.ugc && claimed.ugc.template === ugcRules.KEY);
        // Rejections under appeal keep their money until staff decide.
        const paidOrOpen = paidPerUse ? (claimed.slots.used || 0) : await taskProofModel.countDocuments({
          task_id: id,
          $or: [
            { approval_status: { $in: ["approved", "pending", "resubmit"] } },
            { approval_status: "rejected", "appeal.status": "open" },
          ],
        }).session(session);
        const slotsToRefund = Math.max(0, claimed.slots.max - paidOrOpen);
        // Account Opening: entries already sent keep their money until the
        // provider's last report (settleAccountOpening returns what's left).
        if (claimed.bank && claimed.bank.by_employer) {
          await this.model.updateOne({ _id: id }, { $set: { "bank.kept_entries": paidOrOpen } }, { session });
        }
        refund = pricing.extraSlotsCost(claimed.reward.amount_per_worker, slotsToRefund, claimed.reward.vat_rate ?? 0, pricing.feeRateOf(claimed));
        // Never return more than was charged and not yet refunded.
        refund = Math.min(refund, pricing.round2((claimed.reward.amount || 0) - (claimed.refunded_amount || 0)));
        if (refund <= 0) { refund = 0; return; }

        const adminWallet = await walletModel.findOne({ account: "Admin" }).session(session);
        if (!adminWallet || adminWallet.balance < refund) {
          throw new AppError(500, "Refund could not be processed. Please contact support.");
        }
        await walletModel.findByIdAndUpdate(adminWallet._id, { $inc: { balance: -refund } }, { session });
        await walletModel.findOneAndUpdate({ advertiser_id }, { $inc: { balance: refund } }, { session });
        await this.model.findByIdAndUpdate(id, { $inc: { refunded_amount: refund } }, { session });
        await transactionModel.create(
          [{
            reference: `TASK-REFUND-${id}-${Date.now()}`,
            amount: refund,
            currency: claimed.reward.currency || "NGN",
            status: "success",
            type: "Credit",
            description: `Refund for ${slotsToRefund} unused slots: ${claimed.title}`,
            advertiser_id,
            is_task: true,
            task_id: id,
          }],
          { session },
        );
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(err);
      throw new AppError(500, "Could not close the campaign. Nothing was changed.");
    } finally {
      await session.endSession();
    }
    webhooks.emit(advertiser_id, "campaign.closed", { campaign_id: id, refunded: refund });
    return { refunded: refund };
  });

  /**
   * Account Opening campaigns: after closing, the money kept for sent
   * entries waits for the provider's reports. The employer can settle once no
   * entry is waiting; otherwise it settles itself 90 days after closing.
   * Entries still unconfirmed then are closed as not confirmed, and the worker
   * pay not used (with its fee and VAT) goes back to the employer.
   */
  settleAccountOpening = asyncLibWrapper(async ({ id, advertiser_id = null, system = false }) => {
    const task = await this.model.findById(id);
    if (!task || !task.bank || !task.bank.by_employer || (!system && String(task.advertiser_id) !== String(advertiser_id))) throw new AppError(404, "Task not found.");
    if (!task.closed_at) throw new AppError(400, "Close the campaign first.");
    if (task.bank.settled_at) throw new AppError(400, "This campaign is already settled.");
    const waiting = await taskProofModel.countDocuments({ task_id: id, submission_progress: "UPLOADED_PROOF", approval_status: "pending" });
    const due = Date.now() - new Date(task.closed_at).getTime() >= SETTLE_DAYS * 86400000;
    if (!system && waiting > 0 && !due) {
      throw new AppError(400, `${waiting} ${waiting === 1 ? "entry is" : "entries are"} still waiting for your report. Upload the report first, or wait until ${SETTLE_DAYS} days after closing.`);
    }
    if (system && !due) return { refunded: 0, skipped: true };
    const session = await mongoose.startSession();
    let refund = 0;
    try {
      await session.withTransaction(async () => {
        const claimed = await this.model.findOneAndUpdate({ _id: id, "bank.settled_at": null }, { $set: { "bank.settled_at": new Date() } }, { session, new: true });
        if (!claimed) throw new AppError(400, "This campaign is already settled.");
        await taskProofModel.updateMany(
          { task_id: id, submission_progress: "UPLOADED_PROOF", approval_status: "pending" },
          { $set: { approval_status: "rejected", rejection_reason: "The provider's report never confirmed this account." } },
          { session },
        );
        const kept = Number(claimed.bank.kept_entries) || 0;
        const left = pricing.round2(kept * (claimed.reward.amount_per_worker || 0) - (claimed.reward.spent || 0));
        refund = left > 0 ? pricing.extraSlotsCost(left, 1, claimed.reward.vat_rate ?? 0, pricing.feeRateOf(claimed)) : 0;
        refund = Math.min(refund, pricing.round2((claimed.reward.amount || 0) - (claimed.refunded_amount || 0)));
        if (refund <= 0) { refund = 0; return; }
        const adminWallet = await walletModel.findOne({ account: "Admin" }).session(session);
        if (!adminWallet || adminWallet.balance < refund) throw new AppError(500, "Refund could not be processed. Please contact support.");
        await walletModel.findByIdAndUpdate(adminWallet._id, { $inc: { balance: -refund } }, { session });
        await walletModel.findOneAndUpdate({ advertiser_id: claimed.advertiser_id }, { $inc: { balance: refund } }, { session });
        await this.model.findByIdAndUpdate(id, { $inc: { refunded_amount: refund } }, { session });
        await transactionModel.create([{
          reference: `TASK-SETTLE-${id}-${Date.now()}`, amount: refund, currency: claimed.reward.currency || "NGN", status: "success", type: "Credit",
          description: `Unused account opening pay returned: ${claimed.title}`, advertiser_id: claimed.advertiser_id, is_task: true, task_id: id,
        }], { session });
      });
    } finally {
      await session.endSession();
    }
    return { refunded: refund };
  });

  /**
   * When a campaign is closed, places with work still open (waiting for
   * review, sent back to fix, or a rejection under appeal) keep their money.
   * Once every one of them is decided, whatever was not paid goes back to the
   * employer: its pay, fee and VAT. Before this, a rejection after closing
   * left that money in the Admin wallet for good. Runs hourly; safe to repeat.
   */
  unusedPayOf = (t: { reward?: { fee_rate?: number; vat_rate?: number; amount?: number; spent?: number }; refunded_amount?: number }) => {
    const fr = pricing.feeRateOf(t);
    const vr = Number(t.reward?.vat_rate ?? 0) / 100;
    const net = Math.max(0, (Number(t.reward?.amount) || 0) - (Number(t.refunded_amount) || 0));
    const payPart = net / (1 + fr * (1 + vr));
    return pricing.round2(Math.max(0, payPart - (Number(t.reward?.spent) || 0)));
  };

  settleClosed = asyncLibWrapper(async (id) => {
    const t = await this.model.findById(id).lean();
    if (!t || !t.closed_at || t.closed_settled_at || t.is_admin_created || t.admin_approval_status === "rejected") return { refunded: 0, skipped: true };
    const perUse = (t.data && t.data.template === "data_work") || (t.creative && t.creative.template === "creative") || (t.ugc && t.ugc.template) || (t.bank && t.bank.by_employer);
    if (perUse) return { refunded: 0, skipped: true };
    const open = await taskProofModel.countDocuments({ task_id: id, $or: [{ approval_status: { $in: ["pending", "resubmit"] } }, { approval_status: "rejected", "appeal.status": "open" }, { approval_status: "approved", payout_held: true }] });
    if (open > 0) return { refunded: 0, waiting: open };
    const session = await mongoose.startSession();
    let refund = 0;
    try {
      await session.withTransaction(async () => {
        const claimed = await this.model.findOneAndUpdate({ _id: id, closed_at: { $ne: null }, closed_settled_at: null }, { $set: { closed_settled_at: new Date() } }, { session, new: true });
        if (!claimed) return;
        const unused = this.unusedPayOf(claimed);
        if (unused < 0.5) return; // rounding only
        refund = Math.min(pricing.extraSlotsCost(unused, 1, claimed.reward.vat_rate ?? 0, pricing.feeRateOf(claimed)), pricing.round2((claimed.reward.amount || 0) - (claimed.refunded_amount || 0)));
        if (refund <= 0) { refund = 0; return; }
        const admin = await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: refund } }, { $inc: { balance: -refund } }, { session, new: true });
        if (!admin) throw new AppError(500, "The Admin wallet can't cover this refund. Run a reconciliation.");
        await walletModel.findOneAndUpdate({ advertiser_id: claimed.advertiser_id, account: "Advertiser" }, { $inc: { balance: refund }, $setOnInsert: { account: "Advertiser" } }, { session, upsert: true });
        await this.model.updateOne({ _id: id }, { $inc: { refunded_amount: refund } }, { session });
        await transactionModel.create([{
          reference: `TASK-SETTLE-CLOSED-${id}-${claimed.closed_at.getTime()}`, amount: refund, currency: claimed.reward.currency || "NGN", status: "success", type: "Credit",
          description: `Money kept for open work returned: ${claimed.title}`, advertiser_id: claimed.advertiser_id, is_task: true, task_id: id, ledger_bucket: "escrow",
        }], { session });
      });
    } finally {
      await session.endSession();
    }
    return { refunded: refund };
  });

  settleClosedAll = asyncLibWrapper(async () => {
    const rows = await this.model.find({ closed_at: { $ne: null }, closed_settled_at: null, is_admin_created: { $ne: true }, admin_approval_status: { $ne: "rejected" }, "data.template": { $ne: "data_work" }, "creative.template": { $ne: "creative" }, "ugc.template": null, "bank.by_employer": { $ne: true } }).select("_id").limit(500).lean();
    let settled = 0;
    let refunded = 0;
    for (const r of rows || []) {
      try { const o = await this.settleClosed(r._id); if (o.refunded > 0) { settled += 1; refunded = pricing.round2(refunded + o.refunded); } } catch (err) { logger.error(err); }
    }
    return { checked: (rows || []).length, settled, refunded };
  });

  /** Nightly: settle closed Account Opening campaigns 90 days after closing. */
  settleDueAccountOpening = asyncLibWrapper(async () => {
    const cutoff = new Date(Date.now() - SETTLE_DAYS * 86400000);
    const due = await this.model.find({ "bank.by_employer": true, "bank.settled_at": null, closed_at: { $ne: null, $lte: cutoff } }).select("_id").lean();
    let settled = 0;
    for (const t of due) {
      try { const r = await this.settleAccountOpening({ id: t._id, system: true }); if (!r.skipped) settled++; } catch (err) { logger.error(err); }
    }
    return { settled };
  });

  adminUpdate = asyncLibWrapper(async (params, selectFields = null) => {
    require("../utils/cleanText").campaign(params);
    const { error } = this.validation.update(params);
    if (error) throw new AppError(400, error.details[0].message);

    const doc = await this.model.findById(params.id);
    if (!doc) throw new AppError(404, "Record not found.");

    // Closed review: admins follow the same rule as employers, one review
    // per worker, so workers and reviews must stay equal.
    if (doc.category === "Review") {
      if (Array.isArray(params.closed_review_options)) {
        params.closed_review_options = reviewFlow.tidy(params.closed_review_options);
      }
      const nextKind = reviewFlow.kind({ review_type: params.review_type || doc.review_type });
      const nextMax = typeof params.slots?.max !== "undefined" ? Number(params.slots.max) : doc.slots?.max;
      const touched = Boolean(params.closed_review_options || params.review_type || nextMax !== doc.slots?.max);
      if (nextKind === "Closed" && touched) {
        const opts = params.closed_review_options || doc.closed_review_options || [];
        const bad = reviewFlow.countProblem(opts.length, nextMax);
        if (bad) throw new AppError(400, bad);
      }
      if (params.review_type) params.review_type = nextKind;
    }
    const platformFunded = Boolean(doc.is_admin_created);
    const newPer = params.reward && typeof params.reward.amount_per_worker !== "undefined" ? Number(params.reward.amount_per_worker) : null;
    const newMax = params.slots && typeof params.slots.max !== "undefined" ? Number(params.slots.max) : null;
    if (!platformFunded) {
      if (newPer !== null && newPer !== Number(doc.reward?.amount_per_worker)) throw new AppError(400, "The employer has paid for this campaign, so its pay per worker can't be changed here.");
      if (newMax !== null && newMax !== Number(doc.slots?.max)) throw new AppError(400, "The employer has paid for this campaign, so its number of workers can't be changed here. The employer can add workers and pay for them.");
    }
    if (newMax !== null && newMax < Number(doc.slots?.used || 0)) throw new AppError(400, "Workers can't be fewer than those already taken.");
    let newBudget: number | null = null;
    if (platformFunded && (newPer !== null || newMax !== null)) {
      const per = newPer !== null ? newPer : Number(doc.reward?.amount_per_worker || 0);
      const max = newMax !== null ? newMax : Number(doc.slots?.max || 0);
      if (!(per > 0) || !(max > 0)) throw new AppError(400, "Pay per entry and entries needed must be above 0.");
      newBudget = pricing.round2(per * max);
      const oldBudget = Number(doc.reward?.amount || 0);
      if (newBudget > oldBudget) {
        const sa = doc.spend_approval || {};
        const allowed = sa.status === "approved" ? Number(sa.budget || 0) : spendRules.get().second_approval_over;
        if (spendRules.needsSecondApproval(newBudget) && newBudget > allowed) {
          throw new AppError(400, `A budget of ₦${newBudget.toLocaleString("en-NG")} needs a second approval (limit ₦${Number(allowed).toLocaleString("en-NG")}). Create a new Special Task for the extra entries so another staff member can approve it.`);
        }
        await this._assertPlatformCovers(pricing.round2(newBudget - Number(doc.reward?.spent || 0)), doc._id);
      }
    }
    if (Array.isArray(params.links)) {
      let next: Array<{ url: string; label: string }>;
      try { next = taskLinks.clean(params.links, doc.category); } catch (m) { throw new AppError(400, String(m)); }
      if (next.length !== (doc.links || []).length) throw new AppError(400, "The number of links can't change after posting.");
      params.task_site = next.length ? next[0].url : params.task_site;
      params.links = next;
    }
    const ALLOWED = ["links", "title", "description", "instructions", "task_site", "min_duration", "complexity_rating", "is_screenshot_required", "attachment", "status", "country", "countries", "review_type", "closed_review_options", "category", "sub_category"];
    const set: Record<string, any> = {};
    for (const k of ALLOWED) if (typeof params[k] !== "undefined") set[k] = params[k];
    if (params.approval && typeof params.approval === "object") {
      if (typeof params.approval.num_days !== "undefined") set["approval.num_days"] = params.approval.num_days;
      if (params.approval.mode) set["approval.mode"] = params.approval.mode;
    }
    if (newMax !== null) set["slots.max"] = newMax;
    if (platformFunded && newPer !== null) set["reward.amount_per_worker"] = newPer;
    if (newBudget !== null) set["reward.amount"] = newBudget;

    const update_query = this.model.findByIdAndUpdate(
      params.id,
      { $set: set },
      { new: true },
    );

    // Apply select fields if provided
    if (selectFields) {
      update_query.select(selectFields);
    }

    const updated = await update_query;

    if (!updated) throw new AppError(500, "Internal server error.");

    return updated;
  });

  stats = asyncLibWrapper(async (params) => {
    const { advertiser_id } = params;

    const pipeline = [
      {
        $match: {
          status: true,
          ...(advertiser_id && { advertiser_id }),
        },
      },
      {
        $group: {
          _id: "$completion_status",
          count: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: null,
          active_tasks: {
            $sum: {
              $cond: [{ $eq: ["$_id", "Active"] }, "$count", 0],
            },
          },
          completed_tasks: {
            $sum: {
              $cond: [{ $eq: ["$_id", "Completed"] }, "$count", 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          active_tasks: 1,
          completed_tasks: 1,
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);

    return (
      result[0] || {
        active_tasks: 0,
        completed_tasks: 0,
      }
    );
  });

  userStats = asyncLibWrapper(async (params) => {
    const { user_id } = params;

    const pipeline = [
      {
        $facet: {
          available: [
            {
              $match: {
                status: true,
                completion_status: "Active",
                admin_approval_status: "approved",
              },
            },
            {
              $lookup: {
                from: "taskproofs",
                let: { taskId: "$_id" },
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $and: [
                          { $eq: ["$task_id", "$$taskId"] },
                          {
                            $eq: [
                              "$user_id",
                              new mongoose.Types.ObjectId(`${user_id}`),
                            ],
                          },
                        ],
                      },
                    },
                  },
                ],
                as: "userProof",
              },
            },
            { $match: { userProof: { $size: 0 } } },
            { $count: "count" },
          ],
          pending: [
            {
              $lookup: {
                from: "taskproofs",
                let: { taskId: "$_id" },
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $and: [
                          { $eq: ["$task_id", "$$taskId"] },
                          {
                            $eq: [
                              "$user_id",
                              new mongoose.Types.ObjectId(user_id),
                            ],
                          },
                          {
                            $in: ["$approval_status", ["pending", "resubmit"]],
                          },
                        ],
                      },
                    },
                  },
                ],
                as: "userProof",
              },
            },
            { $match: { userProof: { $ne: [] } } },
            { $count: "count" },
          ],
          completed: [
            {
              $lookup: {
                from: "taskproofs",
                let: { taskId: "$_id" },
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $and: [
                          { $eq: ["$task_id", "$$taskId"] },
                          {
                            $eq: [
                              "$user_id",
                              new mongoose.Types.ObjectId(user_id),
                            ],
                          },
                          {
                            $in: ["$approval_status", ["approved", "rejected"]],
                          },
                        ],
                      },
                    },
                  },
                ],
                as: "userProof",
              },
            },
            { $match: { userProof: { $ne: [] } } },
            { $count: "count" },
          ],
        },
      },
      {
        $project: {
          available_jobs: {
            $ifNull: [{ $arrayElemAt: ["$available.count", 0] }, 0],
          },
          pending_jobs: {
            $ifNull: [{ $arrayElemAt: ["$pending.count", 0] }, 0],
          },
          completed_jobs: {
            $ifNull: [{ $arrayElemAt: ["$completed.count", 0] }, 0],
          },
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);

    return (
      result[0] || { available_jobs: 0, pending_jobs: 0, completed_jobs: 0 }
    );
  });

  _buildSearchStage(searchTerm) {
    const searchRegex = new RegExp(helpers.escapeRegex(searchTerm), "i");
    return {
      $match: {
        $or: [
          { name: searchRegex },
          { email: searchRegex },
          { role: searchRegex },
        ],
      },
    };
  }

  _reviewTextFor = async (
    task: { _id?: unknown; closed_review_options?: string[] },
    proof: { _id?: unknown; closed_review_option?: string | null; createdAt?: Date } | null
  ) => {
    if (!proof) return null;
    if (proof.closed_review_option) return proof.closed_review_option;
    const index = await taskProofModel.countDocuments({
      task_id: task._id,
      createdAt: { $lt: proof.createdAt },
    });
    const text = (task.closed_review_options || [])[index] || null;
    if (text) {
      await taskProofModel.updateOne(
        { _id: proof._id, closed_review_option: null },
        { $set: { closed_review_option: text } }
      );
    }
    return text;
  };

  getClosedReviewOption = asyncLibWrapper(async (params) => {
    const { task_id, user_id } = params;

    const task = await this.model.findById(task_id);
    if (!task) throw new AppError(404, "Task not found.");

    if (task.admin_approval_status !== "approved") {
      throw new AppError(403, "This task is not yet approved.");
    }

    if (task.review_type !== "Closed") {
      throw new AppError(400, "This task does not have closed review options.");
    }

    // A worker who has started always sees their own text, even when every
    // place is now taken.
    const taskProof = await taskProofModel
      .findOne({ task_id, user_id, approval_status: { $ne: "expired" } })
      .sort({ createdAt: -1 });
    let closedReviewOption = await this._reviewTextFor(task, taskProof);

    if (!taskProof) {
      if (task.slots.used >= task.slots.max) {
        throw new AppError(
          400,
          "Sorry, the slot for this task is filled up, please try another.",
        );
      }
      // Not started yet: show the text they would get now.
      const taken = await taskProofModel.distinct("closed_review_option", {
        task_id,
        approval_status: { $ne: "expired" },
      });
      closedReviewOption = reviewFlow.nextOption(task.closed_review_options, taken);
    }
    if (!closedReviewOption) {
      throw new AppError(
        404,
        "No closed review option available for your slot.",
      );
    }

    return { closed_review_option: closedReviewOption };
  });

  /**
   * A campaign went live: tell the workers it is for, in the app only (no
   * email: one email per worker per campaign does not scale), and only those
   * in its countries who were active in the last 30 days. Streamed in batches
   * so a large worker base never sits in memory at once.
   */
  _notifyActiveUsers = wrapper(async (task) => {
    const q: Record<string, unknown> = {
      status: true,
      is_deleted: false,
      is_archived: false,
      updatedAt: { $gte: new Date(Date.now() - 30 * 864e5) },
    };
    const countries = Array.isArray(task.countries) && task.countries.length ? task.countries : task.country ? [task.country] : [];
    if (countries.length && !countries.includes("Global")) q.country = { $in: countries };
    const cursor = userModel.find(q).select("_id email first_name last_name").lean().cursor({ batchSize: 500 });
    for await (const user of cursor) {
      await notificationService.notify(
        "new_task_created",
        {
          email: user.email,
          user_id: user._id,
          type: "SINGLE",
        },
        { email: false, inapp: true },
        {
          task_title: task.title,
          category: task.category,
          reward_amount: task.reward.amount_per_worker || task.reward.amount,
          task_description: task.description,
          first_name: user.first_name,
          last_name: user.last_name,
        },
      ).catch((e) => logger.error(e));
    }
  });

  _notifyAdvertiserTaskStarted = wrapper(async (task, taskProof, user) => {
    // Fetch advertiser details
    const advertiser = await advertiserModel.findById(task.advertiser_id);

    if (!advertiser) {
      return; // Silently fail if advertiser not found
    }

    // Send email notification to advertiser
    notificationService.notify(
      "task_started",
      {
        email: advertiser.email,
      },
      { email: true },
      {
        task_title: task.title,
        user_name: `${user.first_name} ${user.last_name}`,
        user_email: user.email,
        reward_amount: task.reward.amount_per_worker || task.reward.amount,
        advertiser_name: `${advertiser.first_name} ${advertiser.last_name}`,
        frontend_url: process.env.FRONTEND_URL,
        task_id: task._id,
        task_proof_id: taskProof._id,
      },
    );
  });

  _notifyAdminsTaskCreated = wrapper(async (task) => {
    // Fetch advertiser details
    const advertiser = await advertiserModel.findById(task.advertiser_id);

    // Get all active admins
    const admins = await adminModel.find({
      status: true,
      is_archived: false,
    });

    // Send email to each admin
    admins.forEach((admin) => {
      notificationService.notify(
        "admin_task_approval",
        {
          email: admin.email,
        },
        { email: true },
        {
          task_title: task.title,
          category: task.category,
          task_description: task.description,
          reward_amount: task.reward.amount_per_worker || task.reward.amount,
          advertiser_name: `${advertiser.first_name} ${advertiser.last_name}`,
        },
      );
    });
  });

  _notifyAdvertiserTaskRejected = wrapper(async (task, rejection_reason) => {
    const advertiser = await advertiserModel.findById(task.advertiser_id);

    if (!advertiser) {
      return; // Silently fail if advertiser not found
    }

    notificationService.notify(
      "task_rejected",
      {
        email: advertiser.email,
      },
      { email: true },
      {
        task_title: task.title,
        category: task.category,
        rejection_reason,
        advertiser_name: `${advertiser.first_name} ${advertiser.last_name}`,
      },
    );
  });

  adminPendingTasks = asyncLibWrapper(async (params) => {
    const { pageNo, limitNo, search } = params;

    const query = {
      is_archived: false,
      admin_approval_status: "pending",
    };

    const pipeline: Array<Record<string, unknown>> = [
      { $match: query },
      {
        $lookup: {
          from: "advertisers",
          localField: "advertiser_id",
          foreignField: "_id",
          as: "advertiser",
        },
      },
      { $unwind: "$advertiser" },
      { $sort: { createdAt: -1 } },
      {
        $project: {
          title: 1,
          description: 1,
          category: 1,
          sub_category: 1,
          "reward.amount_per_worker": 1,
          "reward.amount": 1,
          "slots.max": 1,
          task_site: 1,
          links: 1,
          createdAt: 1,
          "advertiser.first_name": 1,
          "advertiser.last_name": 1,
          "advertiser.email": 1,
        },
      },
    ];

    if (search) {
      const searchRegex = new RegExp(helpers.escapeRegex(search), "i");
      pipeline.push({
        $match: {
          $or: [
            { title: searchRegex },
            { category: searchRegex },
            { "advertiser.first_name": searchRegex },
            { "advertiser.last_name": searchRegex },
          ],
        },
      });
    }

    const result = await this.model.aggregate([
      ...pipeline,
      ...helpers.buildPaginationStages(pageNo, limitNo),
    ]);

    return result;
  });

  adminRead = asyncLibWrapper(async (params) => {
    const { pageNo, limitNo, download, status, search, admin_approval_status } =
      params;

    const query = {
      is_archived: false,
    };

    if (status === "true") {
      query["status"] = true;
    } else if (status === "false") {
      query["status"] = false;
    }

    if (admin_approval_status) {
      query["admin_approval_status"] = admin_approval_status;
    }

    const pipeline: Array<Record<string, unknown>> = [
      {
        $match: query,
      },
      {
        $lookup: {
          from: "advertisers",
          localField: "advertiser_id",
          foreignField: "_id",
          as: "advertiser",
        },
      },
      {
        $unwind: "$advertiser",
      },
      {
        $lookup: {
          from: "taskproofs",
          localField: "_id",
          foreignField: "task_id",
          as: "submissions",
        },
      },
      {
        $addFields: {
          total_submissions: { $size: "$submissions" },
        },
      },
      {
        $sort: { createdAt: -1 },
      },
      {
        $project: {
          title: 1,
          description: 1,
          status: 1,
          instructions: 1,
          category: 1,
          sub_category: 1,
          review_type: 1,
          "reward.currency": 1,
          "reward.amount_per_worker": 1,
          "reward.amount": 1,
          "slots.max": 1,
          "slots.used": 1,
          task_site: 1,
          links: 1,
          createdAt: 1,
          updatedAt: 1,
          "approval.mode": 1,
          attachment: 1,
          min_duration: 1,
          complexity_rating: 1,
          "advertiser.first_name": 1,
          "advertiser.last_name": 1,
          "advertiser.email": 1,
          total_submissions: 1,
          admin_approval_status: 1,
          admin_rejection_reason: 1,
          is_admin_created: 1,
          closed_at: 1,
          completion_status: 1,
        },
      },
    ];

    if (search) {
      const searchRegex = new RegExp(helpers.escapeRegex(search), "i");

      pipeline.push({
        $match: {
          $or: [
            { title: searchRegex },
            { category: searchRegex },
            { sub_category: searchRegex },
            { "advertiser.first_name": searchRegex },
            { "advertiser.last_name": searchRegex },
          ],
        },
      });
    }

    if (download) return listToCsv(params, this.model, pipeline);

    const result = await this.model.aggregate([
      ...pipeline,
      ...helpers.buildPaginationStages(pageNo, limitNo),
    ]);

    return result;
  });

  adminReadSingle = asyncLibWrapper(async ({ id }) => {
    const pipeline = [
      { $match: { _id: new mongoose.Types.ObjectId(id) } },
      {
        $lookup: {
          from: "advertisers",
          localField: "advertiser_id",
          foreignField: "_id",
          as: "advertiser",
        },
      },
      { $unwind: { path: "$advertiser", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "taskproofs",
          localField: "_id",
          foreignField: "task_id",
          as: "submissions",
        },
      },
      {
        $addFields: {
          total_submissions: { $size: "$submissions" },
        },
      },
      {
        $project: {
          title: 1,
          description: 1,
          status: 1,
          instructions: 1,
          category: 1,
          sub_category: 1,
          review_type: 1,
          reward: 1,
          slots: 1,
          task_site: 1,
          links: 1,
          createdAt: 1,
          updatedAt: 1,
          approval: 1,
          attachment: 1,
          min_duration: 1,
          complexity_rating: 1,
          closed_review_options: 1,
          workflow: 1,
          submissions: {
            closed_review_option: 1,
            approval_status: 1,
            submission_progress: 1,
          },
          "advertiser.first_name": 1,
          "advertiser.last_name": 1,
          "advertiser.email": 1,
          "advertiser.business_name": 1,
          total_submissions: 1,
          admin_approval_status: 1,
          admin_rejection_reason: 1,
          political: 1,
          ugc: 1,
          fmcg: 1,
          bank: 1,
          creative: 1,
          data: 1,
          exceptions: 1,
          is_admin_created: 1,
          closed_at: 1,
          admin_pause: 1,
          stopped_by: 1,
          refunded_amount: 1,
          bundle_rule: 1,
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);
    if (!result || result.length === 0)
      throw new AppError(404, "Record not found.");

    const out = result[0];
    // Reviews: the kind, the steps workers see, and for closed reviews where
    // each review stands and whether reviews and workers match.
    if (out.category === "Review") {
      out.review_type = reviewFlow.kind(out);
      out.workflow = { ...(out.workflow || {}), steps: reviewFlow.stepsFor(out) };
      if (out.review_type === "Closed") out.review_usage = reviewFlow.usage(out, out.submissions);
    }
    delete out.submissions;
    return out;
  });

  adminDelete = asyncLibWrapper(async ({ id }) => {
    const doc = await this.model.findById(id);
    if (!doc) throw new AppError(404, "Record not found.");

    const updated = await this.model.findByIdAndUpdate(
      id,
      { $set: { is_archived: true } },
      { new: true },
    );

    if (!updated) throw new AppError(500, "Internal server error.");
    return updated;
  });

  getTasksByCategory = asyncLibWrapper(async () => {
    const pipeline = [
      {
        $match: {
          status: true,
          is_archived: false,
        },
      },
      {
        $lookup: {
          from: "taskproofs",
          localField: "_id",
          foreignField: "task_id",
          pipeline: [
            {
              $match: {
                approval_status: "approved",
              },
            },
          ],
          as: "completedProofs",
        },
      },
      {
        $group: {
          _id: "$category",
          userCount: {
            $sum: { $size: "$completedProofs" },
          },
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);

    const categoryStats = {};
    result.forEach((item) => {
      const snakeCaseCategory = item._id.toLowerCase().replace(/\s+/g, "_");
      categoryStats[snakeCaseCategory] = item.userCount;
    });

    return categoryStats;
  });

  adminTaskApproval = asyncLibWrapper(async (params) => {
    const { id, admin_approval_status, admin_rejection_reason } = params;

    if (!id || !admin_approval_status) {
      throw new AppError(400, "Task ID and approval status are required.");
    }

    if (!["approved", "rejected"].includes(admin_approval_status)) {
      throw new AppError(400, "Invalid approval status.");
    }

    if (admin_approval_status === "rejected" && !admin_rejection_reason) {
      throw new AppError(400, "Rejection reason is required.");
    }

    const task = await this.model.findById(id);
    if (!task) throw new AppError(404, "Task not found.");
    // A Special Task paid by DailyHustle goes live only through its second approval.
    if (task.spend_approval && task.spend_approval.status === "waiting") {
      throw new AppError(400, "This Special Task is waiting for a second approval of its budget. Another staff member decides it under Approvals.");
    }
    if (task.admin_approval_status === admin_approval_status) {
      throw new AppError(400, `This task is already ${admin_approval_status}.`);
    }

    // Political jobs go live only inside the legal campaign window.
    if (admin_approval_status === "approved" && politicalRules.isPolitical(task.category)) {
      const w = politicalRules.windowState(task.political && task.political.election && task.political.election.date);
      if (!w.ok) throw new AppError(400, `${w.reason} Reject it instead, so the employer is refunded.`);
    }

    // Bundles done in order: a step goes live only after the step before it.
    if (admin_approval_status === "approved" && task.bundle_id && task.bundle_rule && task.bundle_step > 0) {
      const prev = await this.model.findOne({ bundle_id: task.bundle_id, bundle_step: task.bundle_step - 1 }).select("admin_approval_status").lean();
      if (!prev || prev.admin_approval_status !== "approved") {
        throw new AppError(400, `This is step ${task.bundle_step + 1} of a bundle done in order. Approve step ${task.bundle_step} first; if step ${task.bundle_step} is rejected, this step is rejected and refunded with it.`);
      }
    }

    // Closed reviews go live only with one review per worker.
    if (admin_approval_status === "approved" && task.category === "Review" && reviewFlow.kind(task) === "Closed") {
      const bad = reviewFlow.countProblem((task.closed_review_options || []).length, task.slots && task.slots.max);
      if (bad) {
        throw new AppError(
          400,
          `${bad} The employer must fix this before it can go live; reject it with that reason if they can't.`
        );
      }
    }

    let updated;
    if (admin_approval_status === "approved") {
      updated = await this.model.findOneAndUpdate(
        { _id: id, admin_approval_status: { $ne: "approved" }, closed_at: null },
        { $set: { admin_approval_status: "approved", admin_rejection_reason: null } },
        { new: true },
      );
      if (!updated) throw new AppError(400, "This task can't be approved now.");
      // Creative briefs: entries open now, for the number of days the employer chose.
      if (updated.creative && updated.creative.template === creativeRules.KEY && !updated.creative.deadline_at) {
        const d = creativeRules.dates(updated.creative, new Date());
        updated = await this.model.findByIdAndUpdate(id, { $set: { "creative.deadline_at": d.deadline_at, "creative.review_until": d.review_until } }, { new: true });
      }
      this._notifyActiveUsers(updated);
      notificationModel.create({ advertiser_id: updated.advertiser_id, title: "Campaign approved", description: `“${updated.title}” is live. Workers can see it now.`, metadata: { task_id: String(updated._id) } }).catch((e) => logger.error(e));
      webhooks.emit(updated.advertiser_id, "campaign.approved", { campaign_id: updated._id, title: updated.title });
      return updated;
    }

    // Rejecting: the employer gets back everything not already paid out or
    // refunded. Workers who are mid-task on a campaign that was live and is
    // now being pulled keep their reserved money (see closeCampaign).
    const session = await mongoose.startSession();
    let refund = 0;
    try {
      await session.withTransaction(async () => {
        updated = await this.model.findOneAndUpdate(
          { _id: id, admin_approval_status: { $ne: "rejected" }, closed_at: null },
          {
            $set: {
              admin_approval_status: "rejected",
              admin_rejection_reason,
              status: false,
              closed_at: new Date(),
              completion_status: "Completed",
            },
          },
          { session, new: true },
        );
        if (!updated) throw new AppError(400, "This task was already rejected or closed.");
        if (updated.is_admin_created) return;

        // AI data tasks and creative briefs pay per answer or pick: count what was paid.
        const isUgcTask = updated.ugc && updated.ugc.template === ugcRules.KEY;
        const perUse = (updated.data && updated.data.template === "data_work") || (updated.creative && updated.creative.template === "creative") || isUgcTask;
        const open = perUse ? (updated.slots.used || 0) : await taskProofModel.countDocuments({
          task_id: id,
          approval_status: { $in: ["approved", "pending", "resubmit"] },
        }).session(session);
        const slotsToRefund = Math.max(0, updated.slots.max - open);
        refund = Math.min(
          pricing.extraSlotsCost(updated.reward.amount_per_worker, slotsToRefund, updated.reward.vat_rate ?? 0, pricing.feeRateOf(updated)),
          pricing.round2((updated.reward.amount || 0) - (updated.refunded_amount || 0)),
        );
        // UGC: product money held for creators' purchases, if no creator is still working.
        if (isUgcTask && updated.ugc.hold && !updated.ugc.settled_at && !(updated.slots.used > 0)) {
          const left = Math.max(0, (updated.ugc.hold.total || 0) - (updated.ugc.hold.used || 0) - (updated.ugc.hold.refunded || 0));
          if (left > 0) {
            refund = pricing.round2(Math.max(0, refund) + left);
            await this.model.updateOne({ _id: id }, { $inc: { "ugc.hold.refunded": left }, $set: { "ugc.settled_at": new Date() } }, { session });
          }
        }
        if (refund <= 0) { refund = 0; return; }

        const adminWallet = await walletModel.findOne({ account: "Admin" }).session(session);
        if (!adminWallet || adminWallet.balance < refund) {
          throw new AppError(500, "Refund could not be processed: platform wallet is short.");
        }
        await walletModel.findByIdAndUpdate(adminWallet._id, { $inc: { balance: -refund } }, { session });
        await walletModel.findOneAndUpdate(
          { advertiser_id: updated.advertiser_id },
          { $inc: { balance: refund } },
          { session },
        );
        await this.model.findByIdAndUpdate(id, { $inc: { refunded_amount: refund } }, { session });
        await transactionModel.create(
          [{
            reference: `TASK-REJECT-REFUND-${id}-${Date.now()}`,
            amount: refund,
            currency: updated.reward.currency || "NGN",
            status: "success",
            type: "Credit",
            description: `Refund: campaign not approved (${updated.title})`,
            advertiser_id: updated.advertiser_id,
            is_task: true,
            task_id: id,
          }],
          { session },
        );
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(err);
      throw new AppError(500, "Could not reject the task. Nothing was changed.");
    } finally {
      await session.endSession();
    }

    this._notifyAdvertiserTaskRejected(updated, admin_rejection_reason);
    webhooks.emit(updated.advertiser_id, "campaign.rejected", { campaign_id: updated._id, title: updated.title, reason: admin_rejection_reason, refunded: refund });
    // Bundles done in order: the next step depends on this one, so it can't
    // run without it. Reject it too and refund it (which carries on down).
    let alsoRejected: Array<{ id: unknown; refunded: number }> = [];
    if (updated.bundle_id && Number.isInteger(updated.bundle_step)) {
      const next = await this.model.findOne({ bundle_id: updated.bundle_id, bundle_step: updated.bundle_step + 1, bundle_rule: { $ne: null }, admin_approval_status: { $ne: "rejected" }, closed_at: null }).select("_id").lean();
      if (next) {
        try {
          const r = await this.adminTaskApproval({ id: String(next._id), admin_approval_status: "rejected", admin_rejection_reason: `Step ${updated.bundle_step + 1} of this bundle wasn't approved (${admin_rejection_reason}), and this step can only be done after it. Refunded.` });
          alsoRejected = [{ id: next._id, refunded: r.refunded || 0 }, ...(r.also_rejected || [])];
        } catch (e) { logger.error(e); }
      }
    }
    return { ...updated.toObject(), refunded: refund, also_rejected: alsoRejected };
  });

  getAdvertiserSubmissions = asyncLibWrapper(async (params) => {
    const {
      advertiser_id,
      pageNo,
      limitNo,
      filter = "updatedAt",
      order = "-1",
      search,
      download,
    } = params;

    const pipeline: Array<Record<string, unknown>> = [
      {
        $lookup: {
          from: "taskproofs",
          localField: "_id",
          foreignField: "task_id",
          as: "submissions",
        },
      },
      {
        $unwind: "$submissions",
      },
      {
        $match: {
          advertiser_id: new mongoose.Types.ObjectId(`${advertiser_id}`),
          "submissions.is_archived": false,
        },
      },
      {
        $lookup: {
          from: "users",
          localField: "submissions.user_id",
          foreignField: "_id",
          as: "user",
        },
      },
      {
        $unwind: {
          path: "$user",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $addFields: {
          sortField: `$submissions.${filter}`,
        },
      },
      {
        $sort: { sortField: parseInt(order) },
      },
      {
        $project: {
          _id: "$submissions._id",
          date: download
            ? {
                $dateToString: {
                  date: "$submissions.createdAt",
                  format: "%d-%m-%Y %H:%M",
                },
              }
            : "$submissions.createdAt",
          task_id: "$_id",
          task_title: "$title",
          user_id: "$submissions.user_id",
          user: {
            first_name: "$user.first_name",
            last_name: "$user.last_name",
          },
          approval_status: "$submissions.approval_status",
          advertiser_approval_status: "$submissions.advertiser_approval_status",
          admin_approval_status: "$submissions.admin_approval_status",
          date_submitted: "$submissions.date_submitted",
          updatedAt: "$submissions.updatedAt",
        },
      },
    ];

    if (search) {
      const searchRegex = new RegExp(helpers.escapeRegex(search), "i");
      pipeline.push({
        $match: {
          $or: [{ task_title: searchRegex }, { user_name: searchRegex }],
        },
      });
    }

    if (download) return listToCsv(params, this.model, pipeline);

    const data = await this.model.aggregate([
      ...pipeline,
      ...helpers.buildPaginationStages(pageNo, limitNo),
    ]);

    return data;
  });

  _getDefaultQuery() {
    return {};
  }

  /**
   * Nightly job. Approves submissions that nobody reviewed within the
   * campaign's approval days, for BOTH approval modes, so a worker is never
   * left waiting for an employer who doesn't review.
   * Only real submissions count: proof uploaded (UPLOADED_PROOF) and still
   * pending. A task that was only started is never paid.
   */
  /** Campaigns past their end date are closed and unused money refunded (scheduled). */
  closeEnded = asyncLibWrapper(async () => {
    const due = await this.model.find({ closed_at: null, is_archived: false, is_admin_created: { $ne: true }, "schedule.ends_at": { $ne: null, $lte: new Date() } }).select("_id advertiser_id").limit(200).lean();
    let closed = 0;
    for (const t of due) {
      try { await this.closeCampaign({ id: t._id, advertiser_id: t.advertiser_id }); closed++; } catch (err) { logger.error(err); }
    }
    return { closed };
  });

  platformAutoApprove = asyncLibWrapper(async () => {
    // Same rule as the scheduled job: the campaign's own review days (1-14)
    // or the platform default. A campaign with 0 days no longer means
    // "approve everything now".
    const r = await trust.autoApproveOverdue(taskProofService);
    return { total_approved: r.approved, failed_proof_ids: r.failed };
  });
}

module.exports = new TaskService();
