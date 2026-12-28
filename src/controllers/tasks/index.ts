const reviewFlow = require("../../utils/reviewFlow");
const TaskService = require("../../services/tasks");
const TaskProofService = require("../../services/taskProof");
const AnalyticsService = require("../../services/analytics");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

/**
 * task CRUD Controller
 *
 * Handles basic CRUD operations with:
 * - Create, Read, Update, Delete functionality
 * - CSV download capability for read operations
 * - Authentication and authorization checks
 */
const taskController = {
  /** Worker: earnings over time, by work type, approval rate. Own data only. */
  workerInsights: asyncControllerWrapper(async (req, res) => {
    if (req.user.currentUser.type !== "User") return sendResponse(403, "For workers only.")(req, res);
    const data = await AnalyticsService.workerInsights({ user_id: req.user.currentUser._id, days: req.query.days });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  /**
   * Create a new task record
   * @param {Object} req - Express request object
   * @param {Object} req.body - Data for new record
   * @param {Object} req.user.currentUser - Authenticated user
   */
  create: asyncControllerWrapper(async (req, res) => {
    const params = req.body;
    params.advertiser_id = req?.user?.currentUser?._id || "";

    await TaskService.create(params, req.user.currentUser, req);
    sendResponse(
      201,
      "Your campaign has been created and is awaiting approval.",
    )(req, res);
  }),

  /**
   * Retrieve task records with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   * @param {boolean} [req.query.download] - Flag to trigger CSV download
   */
  read: asyncControllerWrapper(async (req, res) => {
    const user_id = req?.user?.currentUser?._id;
    const userTaskIds = await TaskProofService.model.distinct("task_id", {
      user_id,
    });

    // Hide campaigns from employers who blocked this worker, and
    // favourites-only campaigns unless the worker is a favourite.
    const visible = await require("../../services/trust").visibilityFilter(user_id);
    const running = require("../../services/pacing").listFilter();
    const { $or: audienceOr, ...visibleRest } = visible;
    const params = {
      ...req.query,
      ...visibleRest,
      $and: [{ $or: audienceOr }, ...running.$and],
      _id: { $nin: userTaskIds },
      status: true,
      is_archived: false,
    };

    params["projection"] = {
      date: req.query.download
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
      instructions: 1,
      category: 1,
      sub_category: 1,
      "reward.amount": 1,
      "reward.amount_per_worker": 1,
      "reward.currency": 1,
      slots: {
        max: 1,
        used: 1,
      },
      task_site: 1,
      links: 1,
      review_type: 1,
      attachment: 1,
      approval: 1,
      min_duration: 1,
      complexity_rating: 1,
    };

    const data = await TaskService.read(params);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("tasks.csv")
        .type("text/csv")
        .send(data);
    }

    sendResponse(200, "Successfully.", data[0])(req, res);
  }),

  /**
   * Get a single task record by ID
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.user.currentUser - Authenticated user
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.readSingle(
      req.params,
      "title description status instructions category sub_category review_type reward.currency reward.amount_per_worker slots.max slots.used task_site links createdAt updatedAt approval.mode approval.num_days attachment min_duration complexity_rating workflow screening.questions screening.pass_pct audience schedule advertiser_id creative data political ugc fmcg bank business bundle_id bundle_step bundle_rule",
    );
    // The employer's record (stars, approval rate, review speed) for workers.
    let out = data && data.toObject ? data.toObject() : data;
    // Template details workers need (brief, poll, data settings); never the money held for UGC purchases.
    if (out && out.ugc) {
      const { hold, settled_at: settled, ...ugc } = out.ugc; // eslint-disable-line no-unused-vars, @typescript-eslint/no-unused-vars
      out = { ...out, ugc };
    }
    // Reviews: show the steps for this kind of review (campaigns made before
    // this fix had the Closed steps on Open reviews too).
    if (out && out.category === "Review") {
      out = {
        ...out,
        review_type: reviewFlow.kind(out),
        workflow: { ...(out.workflow || {}), steps: reviewFlow.stepsFor(out) },
      };
      // Closed: one review per worker. Workers see how many reviews are left,
      // never the texts themselves (each gets theirs when they start).
      if (out.review_type === "Closed") {
        try {
          const { taskModel, taskProofModel } = require("../../models");
          const t = await taskModel.findById(out._id).select("closed_review_options slots").lean();
          const proofs = await taskProofModel
            .find({ task_id: out._id, closed_review_option: { $ne: null } })
            .select("closed_review_option approval_status submission_progress")
            .lean();
          const u = reviewFlow.usage(t || {}, proofs || []);
          out = { ...out, review_info: { reviews: u.reviews, left: u.left, one_per_worker: true } };
        } catch {
          /* counts are extra; never block the task page */
        }
      }
    }
    // Account opening: what workers need to share the link and know the pay;
    // never the licence details or the money kept for entries.
    if (out && out.bank) {
      if (out.bank.template) {
        const b = out.bank;
        out = { ...out, bank: { template: b.template, provider_type: b.provider_type, bank_name: b.bank_name, link: b.link, referral_code: b.referral_code, min_deposit: b.min_deposit, keep_days: b.keep_days, schedule: b.schedule, payout_days: b.payout_days, milestones: b.milestones, note: b.note } };
      } else {
        delete out.bank;
      }
    }
    // Business accounts: the business's recovery email and phone are shown only
    // to a worker who has started the task (and to the employer and staff).
    if (out && out.business) {
      const viewer = req.user && req.user.currentUser;
      const isWorker = !viewer || !["Advertiser", "Admin"].includes(viewer.type || viewer.role_type);
      let started = false;
      if (isWorker && viewer && viewer._id) {
        try {
          started = Boolean(await require("../../models").taskProofModel.exists({ task_id: out._id, user_id: viewer._id, approval_status: { $in: ["pending", "resubmit"] }, submission_progress: { $in: ["STARTED", "UPLOADED_PROOF"] } }));
        } catch { started = false; }
      }
      if (isWorker && !started) out = { ...out, business: require("../../utils/businessAccounts").forBrowsing(out.business) };
    }
    if (out && out._id) {
      // Count the view; never let a counter failure block the worker.
      require("../../models").taskModel.updateOne({ _id: out._id }, { $inc: { views: 1 } }).catch(() => null);
    }
    if (out && out.advertiser_id) {
      const employer = await require("../../services/ratings").employerRecord(out.advertiser_id).catch(() => null);
      out = { ...out, employer };
      delete out.advertiser_id;
    }
    sendResponse(200, "Successfully.", out)(req, res);
  }),

  /**
   * Update an existing task record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.body - Updated data
   * @param {Object} req.user.currentUser - Authenticated user
   */
  update: asyncControllerWrapper(async (req, res) => {
    await TaskService.update(
      { ...req.body, id: req.params.id },
      req.user.currentUser,
    );
    sendResponse(200, "Successfully.")(req, res);
  }),

  /**
   * Delete an task record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.user.currentUser - Authenticated user
   */
  delete: asyncControllerWrapper(async (req, res) => {
    await TaskService.delete(req.params, req.user.currentUser);
    sendResponse(200, "Successfully.")(req, res);
  }),

  start: asyncControllerWrapper(async (req, res) => {
    const {
      task_id,
      src,
      account_number,
      account_name,
      amount_deposited,
      referred_by,
      link_proofs,
    } = req.body;
    const user_id = req?.user?.currentUser?._id;

    await TaskService.start({
      task_id,
      user_id,
      src,
      link_proofs,
      account_number,
      account_name,
      amount_deposited,
      referred_by,
    });

    sendResponse(200, "Successfully.")(req, res);
  }),

  resubmit: asyncControllerWrapper(async (req, res) => {
    const { task_id, src, link_proofs } = req.body;
    const user_id = req?.user?.currentUser?._id;

    await TaskService.resubmit({ task_id, user_id, src, link_proofs });
    sendResponse(200, "Task resubmitted successfully.")(req, res);
  }),

  getUserTasks: asyncControllerWrapper(async (req, res) => {
    const { type, pageNo, limitNo, search } = req.query;
    const user_id = req?.user?.currentUser?._id;

    const data = await TaskService.getUserTasks({
      user_id,
      type,
      pageNo,
      limitNo,
      search,
    });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  userStats: asyncControllerWrapper(async (req, res) => {
    const user_id = req?.user?.currentUser?._id;

    const data = await TaskService.userStats({ user_id });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  getClosedReviewOption: asyncControllerWrapper(async (req, res) => {
    const { task_id } = req.params;
    const user_id = req?.user?.currentUser?._id;

    const data = await TaskService.getClosedReviewOption({ task_id, user_id });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  getTasksByCategory: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.getTasksByCategory();
    sendResponse(200, "Successfully.", data)(req, res);
  }),
};

module.exports = taskController;
