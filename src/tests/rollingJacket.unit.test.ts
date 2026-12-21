const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const rollingJacketService = require("../services/rollingJacket");
const { rollingJacketModel, settingModel } = require("../models");

let mongoServer;

// This suite connects on its own rather than using tests/setup, which calls
// connectDB() without awaiting it.
beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri(), { dbName: "jacket-test" });
}, 120000);

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

beforeEach(async () => {
  await rollingJacketModel.deleteMany({});
  await settingModel.deleteMany({});
});

const TARGET = 5;

const seedSettings = (overrides = {}) =>
  settingModel.create({
    worker_signup_bonus: 500,
    minimum_withdrawal: 2000,
    rolling_jacket: { is_enabled: true, target_rolls: TARGET },
    ...overrides,
  });

const newUserId = () => new mongoose.Types.ObjectId();

describe("ROLLING JACKET", () => {
  describe("CONFIG", () => {
    it("falls back to defaults when no settings document exists", async () => {
      const config = await rollingJacketService.getConfig();

      expect(config.minimum_withdrawal).toBe(1000);
      expect(config.target_rolls).toBe(10);
      expect(config.is_enabled).toBe(true);
    });

    it("reads the configured minimum and target", async () => {
      await seedSettings();
      const config = await rollingJacketService.getConfig();

      expect(config.minimum_withdrawal).toBe(2000);
      expect(config.target_rolls).toBe(TARGET);
    });
  });

  describe("STREAK", () => {
    it("starts a worker at zero rolls and locked", async () => {
      await seedSettings();
      const status = await rollingJacketService.getStatus(newUserId());

      expect(status.current_rolls).toBe(0);
      expect(status.is_unlocked).toBe(false);
      expect(status.can_withdraw_any_amount).toBe(false);
      expect(status.rolls_remaining).toBe(TARGET);
    });

    it("counts each approved submission as one roll", async () => {
      await seedSettings();
      const userId = newUserId();

      await rollingJacketService.recordApproval(userId);
      await rollingJacketService.recordApproval(userId);

      const status = await rollingJacketService.getStatus(userId);
      expect(status.current_rolls).toBe(2);
      expect(status.rolls_remaining).toBe(TARGET - 2);
      expect(status.is_unlocked).toBe(false);
    });

    it("resets the run when a submission is rejected", async () => {
      await seedSettings();
      const userId = newUserId();

      await rollingJacketService.recordApproval(userId);
      await rollingJacketService.recordApproval(userId);
      await rollingJacketService.recordRejection(userId);

      const status = await rollingJacketService.getStatus(userId);
      expect(status.current_rolls).toBe(0);
      expect(status.best_streak).toBe(2);
    });
  });

  describe("UNLOCK", () => {
    it("unlocks once the target is hit", async () => {
      await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }

      const status = await rollingJacketService.getStatus(userId);
      expect(status.is_unlocked).toBe(true);
      expect(status.can_withdraw_any_amount).toBe(true);
      expect(status.current_rolls).toBe(TARGET);
      expect(status.progress_percent).toBe(100);
      expect(status.jackets_hit).toBe(1);
    });

    it("does not stack further rolls while unlocked", async () => {
      await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET + 3; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }

      const jacket = await rollingJacketModel.findOne({ user_id: userId });
      expect(jacket.current_rolls).toBe(TARGET);
      expect(jacket.jackets_hit).toBe(1);
    });

    it("keeps an unlock the worker already won when a later task is rejected", async () => {
      await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }
      await rollingJacketService.recordRejection(userId);

      const status = await rollingJacketService.getStatus(userId);
      expect(status.is_unlocked).toBe(true);
    });
  });

  describe("CONSUME", () => {
    it("spends the unlock and restarts the run at zero", async () => {
      await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }
      await rollingJacketService.consumeUnlock(userId);

      const status = await rollingJacketService.getStatus(userId);
      expect(status.is_unlocked).toBe(false);
      expect(status.can_withdraw_any_amount).toBe(false);
      expect(status.current_rolls).toBe(0);
      expect(status.jackets_used).toBe(1);
      expect(status.jackets_hit).toBe(1);
    });

    it("is a no-op for a worker who has not hit the jacket", async () => {
      await seedSettings();
      const userId = newUserId();

      await rollingJacketService.recordApproval(userId);
      const result = await rollingJacketService.consumeUnlock(userId);

      expect(result).toBeNull();
      const status = await rollingJacketService.getStatus(userId);
      expect(status.current_rolls).toBe(1);
    });

    it("lets a worker win the jacket again after spending one", async () => {
      await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }
      await rollingJacketService.consumeUnlock(userId);
      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }

      const status = await rollingJacketService.getStatus(userId);
      expect(status.is_unlocked).toBe(true);
      expect(status.jackets_hit).toBe(2);
      expect(status.jackets_used).toBe(1);
    });
  });

  describe("DISABLED", () => {
    it("records nothing and reports disabled when switched off", async () => {
      await seedSettings({
        rolling_jacket: { is_enabled: false, target_rolls: TARGET },
      });
      const userId = newUserId();

      await rollingJacketService.recordApproval(userId);

      const status = await rollingJacketService.getStatus(userId);
      expect(status.is_enabled).toBe(false);
      expect(status.current_rolls).toBe(0);
      expect(status.can_withdraw_any_amount).toBe(false);
    });

    it("withholds an already-won unlock while switched off", async () => {
      const setting = await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }
      expect(
        (await rollingJacketService.getStatus(userId)).can_withdraw_any_amount,
      ).toBe(true);

      // An admin flips the toggle off.
      await settingModel.findByIdAndUpdate(setting._id, {
        $set: { "rolling_jacket.is_enabled": false },
      });

      const off = await rollingJacketService.getStatus(userId);
      expect(off.is_enabled).toBe(false);
      expect(off.can_withdraw_any_amount).toBe(false);
      expect(off.is_unlocked).toBe(false);
    });

    it("gives the unlock back when switched on again", async () => {
      const setting = await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }

      await settingModel.findByIdAndUpdate(setting._id, {
        $set: { "rolling_jacket.is_enabled": false },
      });
      await settingModel.findByIdAndUpdate(setting._id, {
        $set: { "rolling_jacket.is_enabled": true },
      });

      // Progress is preserved across the toggle rather than wiped.
      const back = await rollingJacketService.getStatus(userId);
      expect(back.can_withdraw_any_amount).toBe(true);
      expect(back.current_rolls).toBe(TARGET);
    });

    it("keeps a partial streak through an off/on cycle", async () => {
      const setting = await seedSettings();
      const userId = newUserId();

      await rollingJacketService.recordApproval(userId);

      await settingModel.findByIdAndUpdate(setting._id, {
        $set: { "rolling_jacket.is_enabled": false },
      });
      // Approvals while off are not counted.
      await rollingJacketService.recordApproval(userId);
      await settingModel.findByIdAndUpdate(setting._id, {
        $set: { "rolling_jacket.is_enabled": true },
      });

      const status = await rollingJacketService.getStatus(userId);
      expect(status.current_rolls).toBe(1);
    });
  });

  describe("TARGET CHANGES", () => {
    it("honours the target a jacket was won under after an admin raises it", async () => {
      const setting = await seedSettings();
      const userId = newUserId();

      for (let i = 0; i < TARGET; i += 1) {
        await rollingJacketService.recordApproval(userId);
      }

      await settingModel.findByIdAndUpdate(setting._id, {
        $set: { "rolling_jacket.target_rolls": TARGET + 20 },
      });

      const status = await rollingJacketService.getStatus(userId);
      expect(status.is_unlocked).toBe(true);
      expect(status.target_rolls).toBe(TARGET);
      expect(status.progress_percent).toBe(100);
    });
  });
});
