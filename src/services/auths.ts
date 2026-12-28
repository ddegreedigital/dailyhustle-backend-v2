const bcrypt = require("bcrypt");
const { verifyOAuthToken } = require("../thirdParty/oauth");

const { AppError } = require("../middleware/error");
const {
  referralCodeModel,
  validationModel,
  referralModel,
  walletModel,
  advertiserModel,
  settingModel,
  userModel,
  bonusModel,
} = require("../models");
const AUTH = require("../utils/auths");
const helpers = require("../utils/helpers");
const { storeSession } = require("../models/db/redis");
const TOTP = require("../utils/TOTP");

const validation = require("./validation/auth");
// const store = require("../models/db/redis");

const salt_round = Number(process.env.SALT_ROUND) || 10;
const { asyncLibWrapper } = require("../utils/wrappers");
const { notify, notifyOrThrow } = require("./notifications");
const logger = require("../logger");

const appMap = require("../middleware/appMap");

const lib = {
  /**
   * Welcome bonus for a new worker, paid from DailyHustle's own money (never
   * from employers' campaign money or VAT); queued if that is too low.
   * Note: nothing calls this yet, so no welcome bonus is being paid today.
   */
  creditSignupBonus: asyncLibWrapper(async (user) => {
    if (!user || String(user.type || "").toLowerCase() !== "user") return;
    const settings = await settingModel.findOne();
    const signupBonus = Number(settings?.worker_signup_bonus) || 0;
    if (signupBonus <= 0) return;
    const out = await require("./platformMoney").spend({
      kind: "welcome_bonus", amount: signupBonus, user_id: user._id, reference: `SIGNUP_BONUS_${user._id}`,
      debit: `Signup bonus credited to ${user.first_name || user.email || "worker"} ${user.last_name || ""}`.trim(), credit: "Welcome bonus",
    });
    return out.status === "paid" || out.status === "queued" ? signupBonus : 0;
  }),

  processRegisterUser: asyncLibWrapper(async (params) => {
    const app_config = appMap[params.app];

    // check if user exists
    const existing_email = await app_config.userExistFn(params.email);

    if (existing_email) {
      throw new AppError(409, "Account with this email already exists.");
    }

    // delete previous/pending validation document if user is yet to verify their email
    const pending_validation = await validationModel.findOne({
      email: params.email,
      "totp.status": false,
    });

    if (pending_validation) {
      const delete_pending_validation = await validationModel.findByIdAndDelete(
        pending_validation._id,
      );

      if (!delete_pending_validation) {
        throw new AppError(500, "Internal server error.");
      }
    }

    // create new validation document
    const hash_password = await bcrypt.hash(params.password, Number(salt_round));

    const validation_document = await validationModel.create({
      email: params.email,
      password: hash_password,
      totp: params.totp,
    });

    if (!validation_document) {
      throw new AppError(500, "Internal server error.");
    }

    return {
      email: params.email,
    };
  }),

  register: asyncLibWrapper(async (params) => {
    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app type.");
    }

    const { error } = app_config.validation.register(params);

    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    params.email = params.email.trim().toLowerCase();

    // generate a 6-digit random number as the verification code
    const generated_token = await TOTP.generate(6);

    params.totp = {
      type: "CREATE_ACCOUNT",
      secret: generated_token.secret,
    };

    const register = await lib.processRegisterUser(params);

    // perform notification
    await notifyOrThrow(
      "verify_email",
      { email: register.email },
      {
        verification_code: generated_token.token,
      },
    );

    return register;
  }),

  validateRegistrationToken: async (params) => {
    const { error } = validation.OTP(params);

    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app type.");
    }

    params.id = params.email.trim().toLowerCase();

    const validation_document = await validationModel.findOne({
      email: params.id,
    });

    // validate OTP
    if (!validation_document) {
      throw new AppError(498, "Invalid OTP.");
    }

    // Verify the OTP
    const isValid = await TOTP.verify(
      params.verification_code,
      validation_document.totp.secret,
    );
    if (!isValid) {
      throw new AppError(400, "Invalid OTP.");
    }

    // complete registration - create user with minimal data
    const user = await app_config.Model.create({
      email: validation_document.email,
      password: validation_document.password,
      account_status: "INCOMPLETE",
    });

    if (user) {
      await validationModel.findByIdAndDelete(validation_document.id);
    } else {
      throw new AppError(500, "Sorry, could not verify token at this time.");
    }

    const token = AUTH.getToken(user);
    user.password = null;

    // store session in redis
    await storeSession(user, token);

    notify(
      "welcome_bonus",
      { email: user.email },
      { email: true },
      {
        first_name: user.first_name || "User",
      },
    );

    return { token, requires_onboarding: true };
  },

  resendOTP: asyncLibWrapper(async (params) => {
    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app");
    }

    const { error } = validation.resendOTP(params);
    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    params.identifier = params.identifier.trim().toLowerCase();

    //check existing user
    const existingUser = await app_config.userExistFn(
      params.identifier,
      "-password",
    );
    if (!existingUser) {
      throw new AppError(400, "Account does not exist");
    }

    const generated_token = await TOTP.generate(6);
    params.verification_code = generated_token.token;

    params.totp = {
      type: params.otp_type,
      secret: generated_token.secret,
    };

    if (params.otp_type == "CREATE_ACCOUNT") {
      if (existingUser || existingUser.status) {
        throw new AppError(400, "User already exists.");
      }

      const account = await app_config.Model.findByIdAndUpdate(
        existingUser._id,
        {
          "totp.secret": generated_token.secret,
        },
        {
          new: true,
        },
      );
      if (!account) {
        throw new AppError(400, "Unable to send new OTP, please try again");
      }
    }

    return true;
  }),

  verifyOTP: asyncLibWrapper(async (params, user = null) => {
    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app");
    }

    const { error } = validation.verifyOTP(params);

    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    let existingUser = null;
    if (user) {
      existingUser = await app_config.Model.findById(user._id).select("totp _id email temp");
    } else {
      params.identifier = helpers.formatPhoneNumber(params.identifier);
      existingUser = await app_config.userExistFn(
        params.identifier,
        "totp _id email temp",
      );
    }

    if (!existingUser) {
      throw new AppError(404, "User not found.");
    }

    // Check if the user has a verification code
    if (params.otp_type != existingUser.totp?.type) {
      throw new AppError(400, "Invalid verification type.");
    }

    if (!existingUser.totp?.secret) {
      throw new AppError(400, "User does not have a verification code.");
    }

    // Verify the OTP
    const isValid = await TOTP.verify(params.otp, existingUser.totp.secret);
    if (!isValid) {
      throw new AppError(400, "Invalid OTP.");
    }

    // if (existingUser.totp.type == "CREATE_ACCOUNT") {
    //   //update the user
    //   const user = await userModel.findByIdAndUpdate(existingUser._id, {
    //     account_status: "INCOMPLETE",
    //     totp: { secret: null, type: null },
    //   });

    //   //Create JWT
    //   const token = AUTH.getToken(user);
    //   await store.storeSession(user, token);

    //   return { token: token };
    // }

    return true;
  }),

  onboarding: asyncLibWrapper(async (params, currentUser) => {
    const app_config = appMap[currentUser.type.toLowerCase()];
    const isAdvertiser = currentUser.type.toLowerCase() === "advertiser";

    const validationFn = isAdvertiser
      ? validation.advertiserOnboarding
      : validation.onboarding;
    const { error } = validationFn(params);
    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    if (params.phone) {
      params.phone = helpers.formatPhoneNumber(params.phone.trim());
      const existing_phone = await app_config.userExistFn(params.phone);
      if (
        existing_phone &&
        existing_phone._id.toString() !== currentUser._id.toString()
      ) {
        throw new AppError(
          409,
          "Account with this phone number already exists.",
        );
      }
    }

    if (params.username) {
      const existing_username = await app_config.userExistFn(params.username);
      if (
        existing_username &&
        existing_username._id.toString() !== currentUser._id.toString()
      ) {
        throw new AppError(
          409,
          "This username is already taken, please try another.",
        );
      }
    }

    let referrer_id = null;
    if (params.referral_code) {
      const referralCode = await referralCodeModel.findOne({
        code: params.referral_code,
        status: true,
        is_archived: false,
      });

      if (referralCode) {
        referrer_id = referralCode.user_id;
      }
    }

    const updateData: Record<string, unknown> = {
      first_name: params.first_name,
      last_name: params.last_name,
      username: params.username,
      phone: params.phone,
      country: params.country,
      account_status: "ACTIVE",
    };

    if (isAdvertiser) {
      updateData.account_identifier = params.account_identifier;
    } else {
      updateData.preferred_job_categories = params.preferred_job_categories;
    }

    if (referrer_id) {
      updateData.referrer = referrer_id;
    }

    const user = await app_config.Model.findByIdAndUpdate(
      currentUser._id,
      updateData,
      { new: true },
    );

    if (!user) {
      throw new AppError(500, "Unable to complete onboarding.");
    }

    // Create wallet (idempotent on repeat onboarding calls)
    await walletModel.findOneAndUpdate(
      { [app_config.account_field]: user._id },
      { $setOnInsert: { [app_config.account_field]: user._id, account: app_config.wallet_account } },
      { upsert: true },
    );

    if (referrer_id) {
      await referralModel.create({
        referrer: referrer_id,
        "referred.friend": user._id,
        terms: require("../utils/incentives").referralTerms(),
      });
    }

    user.password = null;
    const responseData: Record<string, unknown> = {
      user_id: user._id,
      email: user.email,
      first_name: user.first_name,
      last_name: user.last_name,
      username: user.username,
      phone: user.phone,
      country: user.country,
    };

    if (isAdvertiser) {
      responseData.account_identifier = user.account_identifier;
    } else {
      responseData.preferred_job_categories = user.preferred_job_categories;
    }

    return responseData;
  }),

  sendOTP: asyncLibWrapper(async (params, user = null) => {
    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app");
    }

    const { error } = validation.sendOTP(params);
    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    params.identifier = params.identifier.trim().toLowerCase();

    //check existing user
    const existingUser = await app_config.userExistFn(
      params.identifier,
      "-password",
    );

    if (!existingUser && (user !== null || params.otp_type !== "CREATE_ACCOUNT")) {
      throw new AppError(404, "Account does not exist");
    }

    const generated_token = await TOTP.generate(6);

    params.totp = {
      type: params.otp_type,
      secret: generated_token.secret,
    };

    let account = null;

    if (params.otp_type == "CREATE_ACCOUNT") {
      if (existingUser && existingUser?.status) {
        throw new AppError(400, "User already exists.");
      }

      if (!existingUser) {
        //no record found
        account = new app_config.Model({
          email: params.identifier,
          totp: params.totp,
          status: false,
        });

        account = await account.save({ validateBeforeSave: false });

        if (!account) {
          throw new AppError(400, "Unable to send new OTP, please try again");
        }

        await notifyOrThrow(
          "verify_email",
          account,
          {
            verification_code: generated_token.token,
          },
        );

        return true;
      }
    }

    account = await app_config.Model.findByIdAndUpdate(existingUser._id, {
      totp: params.totp,
    });

    if (!account) {
      throw new AppError(400, "Unable to send new OTP, please try again");
    }

    await notifyOrThrow(
      "forgot_password",
      account,
      {
        verification_code: generated_token.token,
        first_name: account.first_name,
        last_name: account.last_name,
      },
    );

    return true;
  }),

  verifyUsername: asyncLibWrapper(async (params) => {
    if (!params.username) {
      throw new AppError(400, "Username field is required.");
    }

    const app_config = appMap[params.app];

    const user = await app_config.Model.findOne({ username: params.username });

    let isAvailable = true;

    if (user) {
      isAvailable = false;
    }

    return { isAvailable };
  }),

  login: asyncLibWrapper(async (params) => {
    const app_config = appMap[params.app];

    // Use appropriate validation based on app type
    const { error } = app_config.validation.login(params);

    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    params.identifier = params.identifier.trim();

    const user = await app_config.userExistFn(
      params.identifier,
      "+password +auth_provider +type",
    );

    if (user && user?.type.toLowerCase() !== params.app) {
      throw new AppError(403, "Sorry, you are not allowed to login here.");
    }

    // // Check if user registered with OAuth (skip for username login)
    // const isEmailLogin = params.identifier.includes("@");
    // if (
    //   params.app !== "admin" &&
    //   isEmailLogin &&
    //   user?.auth_provider !== "email"
    // ) {
    //   const provider = user.auth_provider === "google" ? "Google" : "Facebook";
    //   throw new AppError(
    //     400,
    //     `This account is registered with ${provider}. Please login with ${provider}.`
    //   );
    // }

    if (!user) {
      throw new AppError(
        400,
        "Incorrect login credentials. Please check and try again.",
      );
    }

    if (!user.status)
      throw new AppError(
        403,
        "Your account has been suspended, please contact admin support.",
      );

    const valid_password = await bcrypt.compare(params.password, user.password);

    if (!valid_password) {
      throw new AppError(
        400,
        "Incorrect login credentials. Please check and try again.",
      );
    }

    // Handle admin login - send OTP instead of returning token
    if (params.app === "admin") {
      const generated_token = await TOTP.generate(6);

      await app_config.Model.findByIdAndUpdate(user._id, {
        totp: {
          type: "LOGIN",
          secret: generated_token.secret,
        },
      });

      try {
        await notifyOrThrow(
          "admin_login_otp",
          user,
          {
            verification_code: generated_token.token,
            first_name: user.first_name,
            last_name: user.last_name,
          },
        );
      } catch (error) {
        logger.error(
          `Admin login OTP email failed (code=${error.code || "unknown"}, responseCode=${error.responseCode || "none"}, command=${error.command || "unknown"}): ${error.message}`,
        );
        await app_config.Model.findByIdAndUpdate(user._id, {
          $unset: { totp: "" },
        });
        throw new AppError(
          503,
          "Unable to send the admin login code. Please try again.",
        );
      }

      return {
        message:
          "Login OTP sent to your email. Please verify to complete login.",
        requiresOTP: true,
      };
    }

    const token = AUTH.getToken(user);
    await storeSession(user, token);

    return { token: token };
  }),

  forgotPassword: asyncLibWrapper(async (params) => {
    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app");
    }

    const { error } = validation.resendOTP(params);
    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    //get user
    params.identifier = params.identifier.trim().toLowerCase();

    //check existing user
    const existingUser = await app_config.userExistFn(
      params.identifier,
      "+_id email firstname lastname account_status",
    );
    if (!existingUser) {
      throw new AppError(400, "Account does not exist");
    }

    const generated_token = await TOTP.generate(6);

    params.totp = {
      type: "RESET_PASSWORD",
      secret: generated_token.secret,
    };

    const user = await app_config.Model.findByIdAndUpdate(
      existingUser._id,
      {
        totp: params.totp,
      },
      {
        new: true,
      },
    );

    if (!user) {
      throw new AppError(400, "Unable to reset password.");
    }
    return true;
  }),

  resetPassword: asyncLibWrapper(async (params) => {
    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app");
    }

    const { error } = validation.resetPassword(params);
    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    //get user
    params.email = params.email.trim().toLowerCase();

    //check existing user
    const existingUser = await app_config.userExistFn(params.email);
    if (!existingUser) {
      throw new AppError(400, "Account does not exist");
    }

    //verify OTP
    // Check if the user has a verification code
    if (existingUser.totp?.type != "RESET_PASSWORD") {
      throw new AppError(400, "Unable to reset password.");
    }

    if (!existingUser.totp?.secret) {
      throw new AppError(400, "User does not have a verification code.");
    }

    // Verify the OTP
    const isValid = await TOTP.verify(params.otp, existingUser.totp.secret);
    if (!isValid) {
      throw new AppError(400, "Invalid OTP.");
    }

    //success
    const hashed_password = await bcrypt.hash(
      params.new_password,
      Number(salt_round),
    );

    const update_user = await app_config.Model.findByIdAndUpdate(
      existingUser._id,
      {
        $set: {
          password: hashed_password,
          totp: { secret: null, type: null },
        },
      },
      { new: true },
    );

    if (!update_user) {
      throw new AppError(400, "Unable to reset password.");
    }

    // notification
    // notify(
    //   "reset_password_success",
    //   { email: params.email },
    //   { email: true },
    //   { first_name: update_user.first_name }
    // );

    return true;
  }),

  changePassword: asyncLibWrapper(async (params, currentUser) => {
    const { error } = validation.changePassword(params);

    if (error) {
      throw new AppError(400, error.details[0].message);
    }
    const app_config = appMap[currentUser.type.toLowerCase()];

    const user = await app_config.userExistFn(
      currentUser._id,
      "+_id email status account_status password",
    );

    if (!user) throw new AppError(404, "Account not found.");

    // check if current password matches
    const is_current_password_match = await bcrypt.compare(
      params.current_password,
      user.password,
    );

    if (!is_current_password_match) {
      throw new AppError(400, "Current password is incorrect.");
    }

    // hash the new password
    const hash_password = await bcrypt.hash(
      params.new_password,
      Number(salt_round),
    );

    const update_password = await app_config.Model.findByIdAndUpdate(user._id, {
      password: hash_password,
    });

    if (!update_password) throw new AppError(500, "Unable to update");

    return true;
  }),

  validateAdminLogin: asyncLibWrapper(async (params) => {
    const { error } = validation.adminLogin(params);
    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    const app_config = appMap["admin"];

    const admin = await app_config.userExistFn(
      params.identifier,
      "+totp.secret +totp.type +password +type",
    );

    if (!admin) {
      throw new AppError(400, "Admin account not found.");
    }

    if (!admin.status) {
      throw new AppError(403, "Account is inactive.");
    }

    // Verify password again for security
    const valid_password = await bcrypt.compare(params.password, admin.password);
    if (!valid_password) {
      throw new AppError(400, "Invalid credentials.");
    }

    // Verify OTP
    if (!admin.totp || !admin.totp.secret || admin.totp.type !== "LOGIN") {
      throw new AppError(400, "No login OTP found. Please login again.");
    }

    const isValid = await TOTP.verify(params.token, admin.totp.secret);
    if (!isValid) {
      throw new AppError(400, "Invalid or expired OTP.");
    }

    // Clear OTP after successful verification
    await app_config.Model.findByIdAndUpdate(admin._id, {
      $unset: { totp: "" },
    });

    const token = AUTH.getToken(admin);
    await storeSession(admin, token);

    return { token };
  }),

  oauthLogin: asyncLibWrapper(async (params) => {
    const app_config = appMap[params.app];

    if (!app_config) {
      throw new AppError(400, "Invalid app type.");
    }

    const { error } = validation.oauthLogin(params);
    if (error) {
      throw new AppError(400, error.details[0].message);
    }

    // Verify direct OAuth token (Google/Facebook) or legacy Firebase token
    const tokenResult = await verifyOAuthToken(params);

    if (!tokenResult.success) {
      throw new AppError(401, tokenResult.error || "Invalid OAuth token");
    }

    const { uid, email, name, picture, provider } = tokenResult.data;
    const currentProvider =
      provider === "google.com" || provider === "google" ? "google" : "facebook";

    if (!email) {
      throw new AppError(400, "Email is required from OAuth provider");
    }

    // Check for existing users with same email, phone, or username
    const existingEmail = await app_config.userExistFn(email);

    if (existingEmail) {
      // Check if user is trying to use different auth method
      if (existingEmail.auth_provider === "email") {
        throw new AppError(
          400,
          "This email is registered with password. Please login with email and password.",
        );
      }

      if (existingEmail.auth_provider !== currentProvider) {
        const registeredProvider =
          existingEmail.auth_provider === "google" ? "Google" : "Facebook";
        throw new AppError(
          400,
          `This email is registered with ${registeredProvider}. Please login with ${registeredProvider}.`,
        );
      }

      const user = existingEmail;
      // Update OAuth info if needed
      const updateData: Record<string, unknown> = {};
      if (currentProvider === "google" && !existingEmail.google_id) {
        updateData.google_id = uid;
      } else if (currentProvider === "facebook" && !existingEmail.facebook_id) {
        updateData.facebook_id = uid;
      }

      if (Object.keys(updateData).length > 0) {
        await app_config.Model.findByIdAndUpdate(existingEmail._id, updateData);
      }

      const token = AUTH.getToken(user);

      // store session in redis
      await storeSession(user, token);

      const requiresOnboarding = user.account_status === "INCOMPLETE";
      return {
        token,
        isNewUser: false,
        requires_onboarding: requiresOnboarding,
      };
    }

    // Create new user with minimal data (similar to validateRegistrationToken)
    const nameParts = name ? name.split(" ") : ["", ""];
    const userData: Record<string, unknown> = {
      first_name: nameParts[0] || "User",
      last_name: nameParts.slice(1).join(" ") || "Name",
      email: email.toLowerCase(),
      auth_provider: currentProvider,
      photo: picture || null,
      status: true,
      account_status: "INCOMPLETE",
    };

    if (currentProvider === "google") {
      userData.google_id = uid;
    } else if (currentProvider === "facebook") {
      userData.facebook_id = uid;
    }

    const user = await app_config.Model.create(userData);

    const token = AUTH.getToken(user);

    // store session in redis
    await storeSession(user, token);

    notify(
      "welcome_bonus",
      { email: user.email },
      { email: true },
      {
        first_name: user.first_name,
      },
    );

    return { token, isNewUser: true, requires_onboarding: true };
  }),

  findReferral: asyncLibWrapper(async (referral_code) => {
    referral_code.trim();
    if (!referral_code) return false;

    const user = await referralCodeModel.findOne({
      code: referral_code,
      status: true,
    });

    const advertiser = await advertiserModel.findOne({
      my_referral_code: referral_code,
    });

    if (user) {
      return user;
    }

    if (advertiser) {
      return advertiser;
    }

    return false;
  }),

  /** What the worker can pick, for the balloon game. */
  bonusOptions: asyncLibWrapper(async (userId) => {
    const tiers = require("../utils/incentives").get().bonus_tiers;
    const [claimed, budget, settings] = await Promise.all([
      bonusModel.findOne({ user_id: userId }).lean(),
      require("./platformMoney").promoBudget().catch(() => ({ open: true })),
      settingModel.findOne().select("worker_earning_bonus_enabled").lean(),
    ]);
    return {
      enabled: !(settings && settings.worker_earning_bonus_enabled === false) && budget.open,
      tiers: tiers.map((t: { amount: number; pct: number }) => ({ amount: t.amount, percentage: t.pct, bonus: Math.round(t.amount * t.pct) / 100 })),
      claimed: claimed ? { amount: claimed.amount, percentage: claimed.percentage, progress: claimed.amount_claimed, paid: claimed.is_transferred_to_wallet } : null,
    };
  }),

  claimBonus: asyncLibWrapper(async (params) => {
    const { error } = validation.claimBonus(params);
    if (error) throw new AppError(400, error.details[0].message);

    const user = await userModel.findById(params.user_id);
    if (!user) throw new AppError(404, "User not found");

    if (user.account_status !== "ACTIVE") {
      throw new AppError(400, "User has not completed onboarding");
    }

    const settings = await settingModel.findOne();
    if (settings && settings.worker_earning_bonus_enabled === false) throw new AppError(400, "The earning bonus isn't running at the moment.");
    // The tiers DailyHustle sets on the Prices page (utils/incentives.ts).
    const tiers = require("../utils/incentives").get().bonus_tiers;
    const pick = tiers.find((o: { amount: number; pct: number }) => Number(o.amount) === Number(params.amount) && Number(o.pct) === Number(params.percentage));
    if (!pick) throw new AppError(400, "That bonus isn't on offer. Refresh and pick again.");
    // New bonus picks stop when this month's incentive budget is used up.
    const budget = await require("./platformMoney").promoBudget();
    if (!budget.open) throw new AppError(400, "Earning bonuses are full for this month. Try again next month.");
    if (await bonusModel.exists({ user_id: user._id })) throw new AppError(400, "You've already picked your earning bonus.");

    let bonus;
    try {
      bonus = await bonusModel.create({ user_id: user._id, amount: Number(pick.amount), percentage: Number(pick.pct) });
    } catch (err) {
      const e = err as { code?: number };
      if (e && e.code === 11000) throw new AppError(400, "You've already picked your earning bonus.");
      throw err;
    }

    await userModel.findByIdAndUpdate(bonus.user_id, {
      is_bonus_claimed: true,
    });

    return { message: "Bonus claimed successfully", amount: bonus.amount };
  }),
};

module.exports = lib;
