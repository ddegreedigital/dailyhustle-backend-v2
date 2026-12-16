const request = require("supertest");
const bcrypt = require("bcrypt");
const mongoose = require("mongoose");

const { userModel, referralModel, taskModel, taskProofModel, advertiserModel, walletModel } = require("../models");
const app = require("../../app");
const ReferralService = require("../services/referrals");

const req = request(app);
const base_url = "/api/v1/referrals";

describe("REFERRALS", () => {
  let referrer, referred, task, advertiser, token;

  beforeEach(async () => {
    // Create referrer user
    referrer = await userModel.create({
      first_name: "John",
      last_name: "Referrer",
      email: `referrer${Date.now()}@test.com`,
      username: `referrer${Date.now()}`,
      password: bcrypt.hashSync("password", 8),
      my_referral_code: "REF123",
      hustle_points: 0,
    });

    // Create referred user
    referred = await userModel.create({
      first_name: "Jane",
      last_name: "Referred",
      email: `referred${Date.now()}@test.com`,
      username: `referred${Date.now()}`,
      password: bcrypt.hashSync("password", 8),
      referrer: referrer._id,
    });

    // Create referral record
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

    // Create advertiser and wallet
    advertiser = await advertiserModel.create({
      first_name: "Test",
      last_name: "Advertiser",
      email: `advertiser${Date.now()}@test.com`,
      password: bcrypt.hashSync("password", 8),
    });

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

    // Login referrer to get token
    const loginRes = await req
      .post("/api/v1/auths/login")
      .send({ id: referrer.email, password: "password" });
    token = loginRes.body.data.token;
  });

  afterEach(async () => {
    await userModel.deleteMany({});
    await referralModel.deleteMany({});
    await taskModel.deleteMany({});
    await taskProofModel.deleteMany({});
    await advertiserModel.deleteMany({});
    await walletModel.deleteMany({});
  });

  describe("GET /stats", () => {
    it("should return referral stats with zero values for new referrer", async () => {
      const res = await req
        .get(`${base_url}/stats`)
        .auth(token, { type: "bearer" });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        total_referrals: 1,
        total_referral_earnings: 0,
        total_hustle_points: 0,
        rewarded_referrals: 0,
        pending_referrals: 1,
      });
    });

    it("should return updated stats after HP reward", async () => {
      // Award points manually
      await ReferralService.awardReferralPoints(referred._id);

      const res = await req
        .get(`${base_url}/stats`)
        .auth(token, { type: "bearer" });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        total_referrals: 1,
        total_hustle_points: 10,
        rewarded_referrals: 1,
        pending_referrals: 0,
      });
    });
  });

  describe("GET /history", () => {
    it("should return referral history", async () => {
      const res = await req
        .get(`${base_url}/history`)
        .auth(token, { type: "bearer" });

      expect(res.status).toBe(200);
      expect(res.body.data.data).toHaveLength(1);
      expect(res.body.data.data[0]).toMatchObject({
        first_name: "Jane",
        last_name: "Referred",
        email: referred.email,
      });
    });

    it("should support pagination", async () => {
      const res = await req
        .get(`${base_url}/history?pageNo=1&limitNo=5`)
        .auth(token, { type: "bearer" });

      expect(res.status).toBe(200);
      expect(res.body.data.metadata).toMatchObject({
        page: 1,
        limit: 5,
      });
    });
  });

  describe("ReferralService.awardReferralPoints", () => {
    it("should award 10 HP to referrer when referred user completes task", async () => {
      const result = await ReferralService.awardReferralPoints(referred._id);

      expect(result).toMatchObject({
        referrerId: referrer._id,
        pointsAwarded: 10,
        earningsAwarded: 100,
        referredUserId: referred._id,
      });

      // Check referrer's HP balance
      const updatedReferrer = await userModel.findById(referrer._id);
      expect(updatedReferrer.hustle_points).toBe(10);

      // Check referral record
      const referral = await referralModel.findOne({ referrer: referrer._id });
      expect(referral.hustle_points.earned).toBe(10);
      expect(referral.hustle_points.is_rewarded).toBe(true);
      expect(referral.referred.earnings.amount).toBe(100);
    });

    it("should return null if user was not referred", async () => {
      const nonReferredUser = await userModel.create({
        first_name: "Non",
        last_name: "Referred",
        email: `nonref${Date.now()}@test.com`,
        username: `nonref${Date.now()}`,
        password: bcrypt.hashSync("password", 8),
      });

      const result = await ReferralService.awardReferralPoints(nonReferredUser._id);
      expect(result).toBeNull();
    });

    it("should return null if already rewarded", async () => {
      // Award points first time
      await ReferralService.awardReferralPoints(referred._id);
      
      // Try to award again
      const result = await ReferralService.awardReferralPoints(referred._id);
      expect(result).toBeNull();

      // HP should still be 10, not 20
      const updatedReferrer = await userModel.findById(referrer._id);
      expect(updatedReferrer.hustle_points).toBe(10);
    });
  });

  describe("Task Approval Integration", () => {
    it("should automatically award HP when task is approved", async () => {
      // Create task proof
      const taskProof = await taskProofModel.create({
        task_id: task._id,
        user_id: referred._id,
        approval_status: "pending",
        submission_progress: "UPLOADED_PROOF",
      });

      // Approve task (this should trigger HP reward)
      const TaskProofService = require("../services/taskProof");
      await TaskProofService.update({
        id: taskProof._id,
        approval_status: "approved",
        user: { type: "advertiser" }
      });

      // Check if HP was awarded
      const updatedReferrer = await userModel.findById(referrer._id);
      expect(updatedReferrer.hustle_points).toBe(10);

      // Check referral record
      const referral = await referralModel.findOne({ referrer: referrer._id });
      expect(referral.hustle_points.is_rewarded).toBe(true);
    });
  });

  describe("Error Handling", () => {
    it("should return 401 for unauthenticated requests", async () => {
      const res = await req.get(`${base_url}/stats`);
      expect(res.status).toBe(401);
    });

    it("should handle invalid user_id gracefully", async () => {
      const result = await ReferralService.getReferralStats({ 
        user_id: new mongoose.Types.ObjectId() 
      });
      
      expect(result).toMatchObject({
        total_referrals: 0,
        total_referral_earnings: 0,
        total_hustle_points: 0,
        rewarded_referrals: 0,
        pending_referrals: 0,
      });
    });
  });
});