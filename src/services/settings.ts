const { settingModel } = require("../models");
const validation = require("./validation/setting");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper } = require("../utils/wrappers");

class SettingService extends BaseService {
  constructor() {
    super(settingModel, validation);
  }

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
      worker_signup_bonus: 1,
      minimum_withdrawal: 1,
      minimum_spend: 1,
      review_deadline_days: 1,
      vat_pct: 1,
      fx_fee_pct: 1,
      payout_fx: 1,
      funding_bank: 1,
      ai_proof_check: 1,
      rolling_jacket: 1,
    };
  }

  // setting usage of update with selectFields parameter
  updatesetting = asyncLibWrapper(async (params) => {
    const selectFields = "title description user_id"; // Only select specific fields
    return this.update(params, selectFields);
  });

  _getDefaultQuery() {
    return {};
  }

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
}

module.exports = new SettingService();
