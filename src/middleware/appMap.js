const { userModel, advertiserModel, adminModel } = require("../models");
const validation = require("../services/validation/auth");
const userService = require("../services/users");
const advertiserService = require("../services/advertisers");
const adminService = require("../services/admins");

const appMap = {
  user: {
    type: "user",
    userExistFn: userService.userExist,
    Model: userModel,
    validation: {
      register: validation.userRegister,
      login: validation.userLogin,
      oauthLogin: validation.oauthLogin,
    },
    wallet_account: "User",
    account_field: "user_id"
  },
  advertiser: {
    type: "advertiser",
    userExistFn: advertiserService.userExist, // or an advertiser-specific check if available
    Model: advertiserModel,
    validation: {
      register: validation.userRegister, // or advertiser-specific validations
      login: validation.userLogin,
      oauthLogin: validation.oauthLogin,
    },
    wallet_account: "Advertiser",
    account_field: "advertiser_id"
  },
  admin: {
    type: "admin",
    userExistFn: adminService.userExist,
    Model: adminModel,
    validation: {
      login: validation.adminLogin,
    },
    wallet_account: "Admin",
    account_field: "admin_id"
  }
};

module.exports = appMap;
