/**
 * Unit tests for legacy proof detection and TaskProofService.adminApproval payouts.
 */
jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(),
    findOne: jest.fn(),
    find: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    updateMany: jest.fn(),
    updateOne: jest.fn(async () => ({})),
    countDocuments: jest.fn(async () => 0),
    create: jest.fn(),
    exists: jest.fn(),
  });
  return {
    taskModel: mk(),
    taskProofModel: mk(),
    userModel: mk(),
    advertiserModel: mk(),
    adminModel: mk(),
    walletModel: mk(),
    transactionModel: mk(),
    settingModel: mk(),
  };
});
jest.mock("../services/advertisers", () => ({ walletBalance: jest.fn() }));
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/trails", () => ({ create: jest.fn() }));
jest.mock("../services/payments", () => ({
  processTaskPayout: jest.fn(),
  processBulkTaskPayout: jest.fn(),
}));
jest.mock("../services/rollingJacket", () => ({
  recordApproval: jest.fn(),
  recordRejection: jest.fn(),
}));
jest.mock("../services/webhooks", () => ({ emit: jest.fn() }));
jest.mock("../services/payoutHold", () => ({
  decide: jest.fn(async () => null),
  decideMany: jest.fn(async () => new Set()),
  holdFields: jest.fn(() => ({ payout_held: true })),
}));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const payments = require("../services/payments");
const rollingJacket = require("../services/rollingJacket");
const payoutHold = require("../services/payoutHold");
const proofs = require("../services/taskProof");
const { SUBMITTED_PROOF_OR, hasSubmittedProof } = require("../utils/submittedProof");

const TASK = "507f1f77bcf86cd799439011";
const WORKER = "507f1f77bcf86cd799439012";
const ADV = "507f1f77bcf86cd799439013";
const PROOF = "507f1f77bcf86cd799439014";

const baseTask = (over = {}) => ({
  _id: TASK,
  title: "Follow IG page",
  advertiser_id: ADV,
  category: "Social Media",
  reward: { amount: 1000, amount_per_worker: 100, spent: 0 },
  slots: { max: 10, used: 1 },
  ...over,
});

const baseProof = (over = {}) => ({
  _id: PROOF,
  task_id: TASK,
  user_id: WORKER,
  approval_status: "pending",
  advertiser_approval_status: "pending",
  admin_approval_status: "pending",
  is_approved: false,
  is_archived: false,
  submission_progress: "STARTED",
  src: "https://example.com/proof.png",
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  payoutHold.decide.mockResolvedValue(null);
});

describe("hasSubmittedProof", () => {
  test("returns true for UPLOADED_PROOF, non-empty src, or link_proofs", () => {
    expect(hasSubmittedProof({ submission_progress: "UPLOADED_PROOF" })).toBe(true);
    expect(hasSubmittedProof({ submission_progress: "STARTED", src: "https://img/1.png" })).toBe(true);
    expect(hasSubmittedProof({ submission_progress: "STARTED", src: ["https://img/1.png"] })).toBe(true);
    expect(hasSubmittedProof({ submission_progress: "STARTED", src: { username: "@ada" } })).toBe(true);
    expect(hasSubmittedProof({ submission_progress: "STARTED", link_proofs: [{ url: "https://a", shot: "x" }] })).toBe(true);
  });

  test("returns false for STARTED with missing or empty proof", () => {
    expect(hasSubmittedProof(null)).toBe(false);
    expect(hasSubmittedProof({ submission_progress: "STARTED", src: null })).toBe(false);
    expect(hasSubmittedProof({ submission_progress: "STARTED", src: "   " })).toBe(false);
    expect(hasSubmittedProof({ submission_progress: "STARTED", src: [] })).toBe(false);
    expect(hasSubmittedProof({ submission_progress: "STARTED", src: {} })).toBe(false);
  });
});

describe("legacy proof review via employer update", () => {
  test("locks with SUBMITTED_PROOF_OR, pays once, and normalizes submission_progress", async () => {
    const doc = baseProof();
    M.taskProofModel.findById.mockResolvedValue(doc);
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(doc);
    M.taskProofModel.findByIdAndUpdate.mockResolvedValue({ ...doc, approval_status: "approved", submission_progress: "UPLOADED_PROOF" });
    M.userModel.findById.mockResolvedValue({ _id: WORKER, first_name: "Ada", last_name: "Test", email: "ada@test.com" });

    await proofs.update({ id: PROOF, approval_status: "approved", user: { _id: ADV, type: "Advertiser" } });

    expect(M.taskProofModel.findOneAndUpdate.mock.calls[0][0].$or).toEqual(SUBMITTED_PROOF_OR);
    expect(payments.processTaskPayout).toHaveBeenCalledTimes(1);
    expect(M.taskProofModel.findByIdAndUpdate.mock.calls[0][1].$set.submission_progress).toBe("UPLOADED_PROOF");
  });
});

describe("TaskProofService.adminApproval", () => {
  test("approves pending legacy submission, pays once, and updates all status fields", async () => {
    const doc = baseProof();
    M.taskProofModel.findById.mockResolvedValue(doc);
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(doc);
    M.taskProofModel.findByIdAndUpdate.mockResolvedValue({ ...doc, admin_approval_status: "approved", approval_status: "approved" });
    M.userModel.findById.mockResolvedValue({ _id: WORKER, first_name: "Ada", last_name: "Test", email: "ada@test.com" });

    await proofs.adminApproval({ id: PROOF, admin_approval_status: "approved" });

    expect(M.taskProofModel.findOneAndUpdate.mock.calls[0][0]).toMatchObject({
      _id: PROOF,
      admin_approval_status: { $ne: "approved" },
      approval_status: { $ne: "expired" },
      review_lock: null,
    });
    expect(payments.processTaskPayout).toHaveBeenCalledTimes(1);
    const set = M.taskProofModel.findByIdAndUpdate.mock.calls[0][1].$set;
    expect(set).toMatchObject({
      admin_approval_status: "approved",
      advertiser_approval_status: "approved",
      approval_status: "approved",
      is_approved: true,
      submission_progress: "UPLOADED_PROOF",
      review_lock: null,
    });
    expect(rollingJacket.recordApproval).toHaveBeenCalledWith(WORKER);
  });

  test("does not double-pay when employer already approved submission", async () => {
    const doc = baseProof({
      submission_progress: "UPLOADED_PROOF",
      approval_status: "approved",
      advertiser_approval_status: "approved",
    });
    M.taskProofModel.findById.mockResolvedValue(doc);
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(doc);
    M.taskProofModel.findByIdAndUpdate.mockResolvedValue({ ...doc, admin_approval_status: "approved", is_approved: true });

    await proofs.adminApproval({ id: PROOF, admin_approval_status: "approved" });

    expect(payments.processTaskPayout).not.toHaveBeenCalled();
    expect(rollingJacket.recordApproval).not.toHaveBeenCalled();
    expect(M.taskProofModel.findByIdAndUpdate.mock.calls[0][1].$set).toMatchObject({
      admin_approval_status: "approved",
      approval_status: "approved",
      is_approved: true,
      review_lock: null,
    });
  });

  test("refuses to approve submission with no uploaded proof", async () => {
    M.taskProofModel.findById.mockResolvedValue(baseProof({ src: "", submission_progress: "STARTED" }));
    M.taskModel.findById.mockResolvedValue(baseTask());

    await expect(proofs.adminApproval({ id: PROOF, admin_approval_status: "approved" })).rejects.toThrow(
      "no proof uploaded yet",
    );
    expect(payments.processTaskPayout).not.toHaveBeenCalled();
  });

  test("rejects submission with lock, clears payout_held, and records rejection", async () => {
    const doc = baseProof({ payout_held: true, approval_status: "approved" });
    M.taskProofModel.findById.mockResolvedValue(doc);
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(doc);
    M.taskProofModel.findByIdAndUpdate.mockResolvedValue({ ...doc, admin_approval_status: "rejected", approval_status: "rejected" });
    M.userModel.findById.mockResolvedValue({ _id: WORKER, first_name: "Ada", last_name: "Test", email: "ada@test.com" });

    await proofs.adminApproval({ id: PROOF, admin_approval_status: "rejected", rejection_reason: "Blurry screenshot" });

    expect(M.taskProofModel.findOneAndUpdate.mock.calls[0][0]).toMatchObject({
      _id: PROOF,
      admin_approval_status: { $ne: "rejected" },
      review_lock: null,
    });
    expect(M.taskProofModel.findByIdAndUpdate.mock.calls[0][1].$set).toMatchObject({
      admin_approval_status: "rejected",
      approval_status: "rejected",
      is_approved: false,
      admin_rejection_reason: "Blurry screenshot",
      payout_held: false,
      review_lock: null,
    });
    expect(rollingJacket.recordRejection).toHaveBeenCalledWith(WORKER);
  });
});
