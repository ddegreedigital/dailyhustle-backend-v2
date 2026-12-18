const mongoose = require("mongoose");
const { userModel, referralModel } = require("../models");
const ReferralService = require("../services/referrals");

describe("ReferralService Unit Tests", () => {
  let referrer, referred, referral;

  beforeEach(async () => {
    referrer = await userModel.create({
      first_name: "John",
      last_name: "Referrer",
      email: `referrer${Date.now()}@test.com`,
      username: `referrer${Date.now()}`,
      password: "hashedpassword",
      hustle_points: 0,
    });

    referred = await userModel.create({
      first_name: "Jane",
      last_name: "Referred",
      email: `referred${Date.now()}@test.com`,
      username: `referred${Date.now()}`,
      password: "hashedpassword",
      referrer: referrer._id,
    });

    referral = await referralModel.create({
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
  });

  afterEach(async () => {
    await userModel.deleteMany({});
    await referralModel.deleteMany({});
  });

  describe("awardReferralPoints", () => {
    it("should award 10 HP correctly", async () => {
      const result = await ReferralService.awardReferralPoints(referred._id);

      expect(result.pointsAwarded).toBe(10);
      expect(result.referrerId.toString()).toBe(referrer._id.toString());

      const updatedReferrer = await userModel.findById(referrer._id);
      expect(updatedReferrer.hustle_points).toBe(10);
    });

    it("should handle non-existent user", async () => {
      const fakeId = new mongoose.Types.ObjectId();
      const result = await ReferralService.awardReferralPoints(fakeId);
      expect(result).toBeNull();
    });
  });

  describe("getReferralStats", () => {
    it("should return correct stats", async () => {
      const stats = await ReferralService.getReferralStats({ user_id: referrer._id });

      expect(stats).toMatchObject({
        total_referrals: 1,
        total_referral_earnings: 0,
        total_hustle_points: 0,
        rewarded_referrals: 0,
        pending_referrals: 1,
      });
    });

    it("should return zero stats for user with no referrals", async () => {
      const newUser = await userModel.create({
        first_name: "No",
        last_name: "Referrals",
        email: `noref${Date.now()}@test.com`,
        username: `noref${Date.now()}`,
        password: "hashedpassword",
      });

      const stats = await ReferralService.getReferralStats({ user_id: newUser._id });

      expect(stats).toMatchObject({
        total_referrals: 0,
        total_referral_earnings: 0,
        total_hustle_points: 0,
        rewarded_referrals: 0,
        pending_referrals: 0,
      });
    });
  });
});