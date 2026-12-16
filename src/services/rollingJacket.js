const { rollingJacketModel, settingModel } = require("../models");
const { asyncLibWrapper, wrapper } = require("../utils/wrappers");

// Fallbacks used when no settings document has been created yet.
const DEFAULT_MINIMUM_WITHDRAWAL = 1000;
const DEFAULT_TARGET_ROLLS = 10;

/**
 * Rolling jacket: a worker who gets `target_rolls` submissions approved in a
 * row unlocks a single withdrawal that ignores the platform minimum. A
 * rejection before the target resets the run.
 */
class RollingJacketService {
  /**
   * Withdrawal/jacket configuration, with defaults applied. There is only ever
   * one settings document on this platform.
   */
  getConfig = asyncLibWrapper(async () => {
    const setting = await settingModel.findOne().lean();

    const minimum_withdrawal = Number(setting?.minimum_withdrawal);
    const target_rolls = Number(setting?.rolling_jacket?.target_rolls);

    return {
      minimum_withdrawal:
        Number.isFinite(minimum_withdrawal) && minimum_withdrawal > 0
          ? minimum_withdrawal
          : DEFAULT_MINIMUM_WITHDRAWAL,
      target_rolls:
        Number.isFinite(target_rolls) && target_rolls > 0
          ? target_rolls
          : DEFAULT_TARGET_ROLLS,
      is_enabled: setting?.rolling_jacket?.is_enabled !== false,
    };
  });

  /**
   * The worker's jacket record, created empty on first read so the dashboard
   * always has something to show.
   */
  _getOrCreate = async (userId) => {
    // Upsert rather than find-then-create: two submissions approved at the
    // same moment would otherwise race and trip the unique index on user_id.
    return rollingJacketModel.findOneAndUpdate(
      { user_id: userId },
      { $setOnInsert: { user_id: userId } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
  };

  /**
   * Everything the worker UI needs to render the jacket: progress, whether the
   * minimum is currently waived, and the minimum itself.
   */
  getStatus = asyncLibWrapper(async (userId) => {
    const config = await this.getConfig();
    const jacket = await this._getOrCreate(userId);

    // A jacket won under an older target keeps the target it was won under.
    const target = jacket.is_unlocked
      ? jacket.target_at_unlock || config.target_rolls
      : config.target_rolls;

    const current = Math.min(jacket.current_rolls, target);

    return {
      is_enabled: config.is_enabled,
      current_rolls: current,
      target_rolls: target,
      rolls_remaining: Math.max(target - current, 0),
      progress_percent: target > 0 ? Math.round((current / target) * 100) : 0,
      is_unlocked: config.is_enabled && jacket.is_unlocked,
      unlocked_at: jacket.unlocked_at || null,
      last_roll_at: jacket.last_roll_at || null,
      best_streak: jacket.best_streak,
      jackets_hit: jacket.jackets_hit,
      jackets_used: jacket.jackets_used,
      minimum_withdrawal: config.minimum_withdrawal,
      // When true the worker may withdraw any amount in their wallet.
      can_withdraw_any_amount: config.is_enabled && jacket.is_unlocked,
    };
  });

  /**
   * Count one approved submission towards the streak. Once the jacket is
   * unlocked the streak is frozen until the unlock is spent, so a worker
   * cannot bank several free withdrawals at once.
   *
   * Failures here must never block a payout, so this is wrapped rather than
   * allowed to throw into the approval flow.
   */
  recordApproval = wrapper(async (userId) => {
    const config = await this.getConfig();
    if (!config.is_enabled) return null;

    const jacket = await this._getOrCreate(userId);
    if (jacket.is_unlocked) return jacket;

    jacket.current_rolls += 1;
    jacket.last_roll_at = new Date();

    if (jacket.current_rolls > jacket.best_streak) {
      jacket.best_streak = jacket.current_rolls;
    }

    if (jacket.current_rolls >= config.target_rolls) {
      jacket.current_rolls = config.target_rolls;
      jacket.is_unlocked = true;
      jacket.unlocked_at = new Date();
      jacket.target_at_unlock = config.target_rolls;
      jacket.jackets_hit += 1;
    }

    await jacket.save();
    return jacket;
  });

  /**
   * A rejection breaks the run. An unlock that has already been won is kept —
   * the worker earned it — only the streak towards the next one is cleared.
   */
  recordRejection = wrapper(async (userId) => {
    const config = await this.getConfig();
    if (!config.is_enabled) return null;

    const jacket = await this._getOrCreate(userId);
    if (jacket.is_unlocked) return jacket;

    jacket.current_rolls = 0;
    await jacket.save();
    return jacket;
  });

  /**
   * Spend the unlock on a withdrawal and start the worker over at zero.
   * Called only after the withdrawal has actually gone through.
   */
  consumeUnlock = wrapper(async (userId) => {
    const jacket = await rollingJacketModel.findOne({ user_id: userId });
    if (!jacket || !jacket.is_unlocked) return null;

    jacket.is_unlocked = false;
    jacket.unlocked_at = null;
    jacket.target_at_unlock = null;
    jacket.current_rolls = 0;
    jacket.jackets_used += 1;

    await jacket.save();
    return jacket;
  });
}

module.exports = new RollingJacketService();
