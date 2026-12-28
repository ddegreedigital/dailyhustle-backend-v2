const PayoutService = require("../../services/payouts");
const userService = require("../../services/users");
const rollingJacketService = require("../../services/rollingJacket");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const { AppError } = require("../../middleware/error");
/** Keep only fields a person may change on their own account; refuse the rest. */
const pickSelf = (body = {}, allowed) => {
  const extra = Object.keys(body || {}).filter((k) => !allowed.includes(k));
  if (extra.length) throw new AppError(400, `These details can't be changed here: ${extra.join(", ")}.`);
  return Object.fromEntries(allowed.filter((k) => k in body).map((k) => [k, body[k]]));
};

const userController = {
  /**
   * Create a new user
   * @param {Object} req - Express request object
   * @param {Object} req.body - User data
   */
  create: asyncControllerWrapper(async (req, res) => {
    const user = await userService.create(req.body);
    sendResponse(201, "User created successfully", user)(req, res);
  }),

  /**
   * Get all users
   * @param {Object} req - Express request object
   */
  readAll: asyncControllerWrapper(async (req, res) => {
    const users = await userService.readAll();
    sendResponse(200, "Users retrieved successfully", users)(req, res);
  }),

  /**
   * Get a single user by ID
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains user ID
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const user = await userService.readSingle(
      { id: req.user.currentUser._id },
      "-temp -totp -password"
    );
    sendResponse(200, "Successfully", user)(req, res);
  }),

  /**
   * Update a user
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains user ID
   * @param {Object} req.body - Updated user data
   */
  // A worker may change only their own profile details. Status, level,
  // points, referral, role, password and verification are set by the
  // platform, never by the worker (anything else in the body is refused).
  update: asyncControllerWrapper(async (req, res) => {
    const body = pickSelf(req.body, ["first_name", "last_name", "photo", "phone", "kyc", "qualifications", "preferred_job_categories"]);
    const user = await userService.update(
      { ...body, user_id: req.user.currentUser._id },
      req.user.currentUser,
      "-temp -totp"
    );
    sendResponse(200, "Successfully", user)(req, res);
  }),

  /**
   * Delete a user
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains user ID
   */
  delete: asyncControllerWrapper(async (req, res) => {
    await userService.delete(req.params);
    sendResponse(200, "User deleted successfully")(req, res);
  }),

  walletBalance: asyncControllerWrapper(async (req, res) => {
    const params = req.sanitizedQuery;
    params["user_id"] = req.user.currentUser._id;

    const data = await userService.walletBalance(params);
    sendResponse(200, "Successfully", data)(req, res);
  }),

  addBankAccount: asyncControllerWrapper(async (req, res) => {
    const bankAccounts = await userService.addBankAccount(
      req.body,
      req.user.currentUser._id
    );
    sendResponse(
      200,
      "Bank account added successfully",
      bankAccounts
    )(req, res);
  }),

  setDefaultAccount: asyncControllerWrapper(async (req, res) => {
    const bankAccounts = await userService.setDefaultAccount(
      req.body,
      req.user.currentUser._id
    );
    sendResponse(
      200,
      "Default account updated successfully",
      bankAccounts
    )(req, res);
  }),

  /** The signed-in worker's saved bank accounts (account numbers as stored; only ever returned to their owner). */
  getBankAccounts: asyncControllerWrapper(async (req, res) => {
    const user = await require("../../models").userModel.findById(req.user.currentUser._id).select("bank_accounts").lean();
    sendResponse(200, "OK", (user && user.bank_accounts) || [])(req, res);
  }),

  removeBankAccount: asyncControllerWrapper(async (req, res) => {
    const params = { ...req.body, account_id: req.params.accountId };
    const bankAccounts = await userService.removeBankAccount(
      params,
      req.user.currentUser._id
    );
    sendResponse(
      200,
      "Bank account removed successfully",
      bankAccounts
    )(req, res);
  }),

  verifyAccount: asyncControllerWrapper(async (req, res) => {
    const accountInfo = await userService.verifyAccountNumber(req.body);
    sendResponse(200, "Account verified successfully", accountInfo)(req, res);
  }),

  getBanks: asyncControllerWrapper(async (req, res) => {
    const banks = await userService.getBanks();
    sendResponse(200, "Banks retrieved successfully", banks)(req, res);
  }),

  withdrawal: asyncControllerWrapper(async (req, res) => {
    const { error } = require("../../services/validation/user").withdrawal(req.body);
    if (error) return sendResponse(400, error.details[0].message)(req, res);
    const result = await PayoutService.request({ userId: req.user.currentUser._id, ...req.body }, userService);
    sendResponse(200, result.held_for_kyc ? "Set aside until your ID is approved" : "Withdrawal initiated successfully", result)(req, res);
  }),

  payoutOptions: asyncControllerWrapper(async (req, res) => {
    const data = await PayoutService.options(req.user.currentUser._id);
    sendResponse(200, "Successfully", data)(req, res);
  }),

  cancelHeldWithdrawal: asyncControllerWrapper(async (req, res) => {
    const data = await PayoutService.cancelHeld(req.user.currentUser._id, req.params.id);
    sendResponse(200, "Cancelled. The money is back in your wallet.", data)(req, res);
  }),

  heldPayouts: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully", await require("../../services/payoutHold").mine(req.user.currentUser._id))(req, res);
  }),

  cashoutPlans: asyncControllerWrapper(async (req, res) => {
    const data = await PayoutService.plans({ kind: String(req.query.kind || ""), provider: String(req.query.provider || "") });
    sendResponse(200, "Successfully", data)(req, res);
  }),

  cashout: asyncControllerWrapper(async (req, res) => {
    const data = await PayoutService.cashout(req.user.currentUser._id, req.body || {});
    sendResponse(200, data.message, data)(req, res);
  }),

  getTopEarners: asyncControllerWrapper(async (req, res) => {
    const data = await userService.getTopEarners();
    sendResponse(200, "Successfully", data)(req, res);
  }),

  bonusBalance: asyncControllerWrapper(async (req, res) => {
    const data = await userService.bonusBalance(req.user.currentUser._id);
    sendResponse(200, "Successfully", data)(req, res);
  }),

  /**
   * Rolling jacket progress for the signed-in worker, plus the withdrawal
   * minimum the jacket can waive.
   */
  rollingJacket: asyncControllerWrapper(async (req, res) => {
    const data = await rollingJacketService.getStatus(req.user.currentUser._id);
    sendResponse(200, "Rolling jacket status retrieved successfully", data)(
      req,
      res,
    );
  }),
};

module.exports = userController;
