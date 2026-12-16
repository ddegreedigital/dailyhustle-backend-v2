const { adminModel } = require("../models");
const validation = require("./validation/auth");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper } = require("../utils/wrappers");

class AdminService extends BaseService {
  constructor() {
    super(adminModel, validation);
  }

  userExist = asyncLibWrapper(async (id, selectProperties = null) => {
    if (!id) throw new Error("Invalid admin identifier");

    const orConditions = helpers.buildIdentifierConditions(id);
    if (orConditions.length === 0) {
      throw new Error("No valid identifier format provided");
    }

    let query = adminModel.findOne({ $or: orConditions });
    if (selectProperties) query = query.select(selectProperties);
    return query;
  });
}

module.exports = new AdminService();