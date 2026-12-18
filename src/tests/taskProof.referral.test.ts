const bcrypt = require("bcrypt");
const { userModel, referralModel, taskModel, taskProofModel, advertiserModel, walletModel, transactionModel } = require("../models");
const TaskProofService = require("../services/taskProof");

describe("TaskProof Referral Integration", () => {
  let referrer, referred, task, advertiser, taskProof;

  beforeEach(async () => {
    // Create users
    referrer = await userModel.create({
      first_name: "John",
      last_name: "Referrer",
      email: `referrer${Date.now()}@test.com`,
      username: `referrer${Date.now()}`,
      password: bcrypt.hashSync("password", 8),
      hustle_points: 0,
    });

    referred = await userModel.create({
      first_name: "Jane",
      last_name: "Referred",
      email: `referred${Date.now()}@test.com`,
      username: `referred${Date.now()}`,
      password: bcrypt.hashSync("password", 8),
      referrer: referrer._id,
    });

    // Create referral
    await referralModel.create({
      referrer: referrer._id,
      referred: {
        friend: referred._id,
        earnings: { amount: 0, currency: "NGN" }
      },
      hustle_points: {
        earned: 0,
        is_rewarded: false
      }
    });

    // Create advertiser
    advertiser = await advertiserModel.create({
      first_name: "Test",
      last_name: "Advertiser",
      email: `advertiser${Date.now()}@test.com`,
      password: bcrypt.hashSync("password", 8),
    });

    // Create wallets
    await walletModel.create({
      advertiser_id: advertiser._id,
      account: "Advertiser",
      balance: 10000,
    });

    await walletModel.create({
      user_id: referred._id,
      account: "User",
      balance: 0,
    });

    // Create task
    task = await taskModel.create({
      title: "Test Task",
      advertiser_id: advertiser._id,
      description: "Test description",
      category: "Social Media",
      sub_category: "Instagram",
      instructions: "Follow account",
      country: "Nigeria",
      reward: { amount: 1000, amount_per_worker: 100, currency: "NGN" },
      slots: { max: 10, used: 0 },
      is_screenshot_required: true,
      approval: { num_days: 3, mode: "Platform" }
    });

    // Create task proof
    taskProof = await taskProofModel.create({
      task_id: task._id,
      user_id: referred._id,
      approval_status: "pending",
      submission_progress: "UPLOADED_PROOF",
    });
  });

  afterEach(async () => {
    await userModel.deleteMany({});
    await referralModel.deleteMany({});
    await taskModel.deleteMany({});
    await taskProofModel.deleteMany({});
    await advertiserModel.deleteMany({});
    await walletModel.deleteMany({});
    await transactionModel.deleteMany({});
  });

  it("should award HP when task is approved", async () => {
    await TaskProofService.update({
      id: taskProof._id,
      approval_status: "approved",
      user: { type: "advertiser" }
    });

    // Check referrer got HP
    const updatedReferrer = await userModel.findById(referrer._id);
    expect(updatedReferrer.hustle_points).toBe(10);

    // Check referral is marked as rewarded
    const referral = await referralModel.findOne({ referrer: referrer._id });
    expect(referral.hustle_points.is_rewarded).toBe(true);
    expect(referral.hustle_points.earned).toBe(10);
  });

  it("should not award HP twice for same referral", async () => {
    // Approve first task
    await TaskProofService.update({
      id: taskProof._id,
      approval_status: "approved",
      user: { type: "advertiser" }
    });

    // Create second task proof for same user
    const taskProof2 = await taskProofModel.create({
      task_id: task._id,
      user_id: referred._id,
      approval_status: "pending",
      submission_progress: "UPLOADED_PROOF",
    });

    // Approve second task
    await TaskProofService.update({
      id: taskProof2._id,
      approval_status: "approved",
      user: { type: "advertiser" }
    });

    // HP should still be 10, not 20
    const updatedReferrer = await userModel.findById(referrer._id);
    expect(updatedReferrer.hustle_points).toBe(10);
  });

  it("should not award HP for non-referred users", async () => {
    // Create non-referred user
    const nonReferred = await userModel.create({
      first_name: "Non",
      last_name: "Referred",
      email: `nonref${Date.now()}@test.com`,
      username: `nonref${Date.now()}`,
      password: bcrypt.hashSync("password", 8),
    });

    await walletModel.create({
      user_id: nonReferred._id,
      account: "User",
      balance: 0,
    });

    const taskProofNonRef = await taskProofModel.create({
      task_id: task._id,
      user_id: nonReferred._id,
      approval_status: "pending",
      submission_progress: "UPLOADED_PROOF",
    });

    await TaskProofService.update({
      id: taskProofNonRef._id,
      approval_status: "approved",
      user: { type: "advertiser" }
    });

    // Referrer HP should remain 0
    const updatedReferrer = await userModel.findById(referrer._id);
    expect(updatedReferrer.hustle_points).toBe(0);
  });
});