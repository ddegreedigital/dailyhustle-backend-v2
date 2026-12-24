const Joi = require("joi");

exports.registerDriver = (model) => {
  const schema = Joi.object({
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
    first_name: Joi.string().required().max(50).messages({
      "any.required": "First name is required",
      "string.empty": "First name cannot be empty",
      "string.max": "First name cannot exceed 50 characters",
    }),
    last_name: Joi.string().required().max(50).messages({
      "any.required": "Last name is required",
      "string.empty": "Last name cannot be empty",
      "string.max": "Last name cannot exceed 50 characters",
    }),
    phone: Joi.string()
      .pattern(/^[0-9]{10,15}$/)
      .required()
      .messages({
        "any.required": "Phone number is required",
        "string.pattern.base": "Please enter a valid phone number",
        "string.empty": "Phone number cannot be empty",
      }),
    email: Joi.string().email().required().messages({
      "any.required": "Email is required",
      "string.email": "Please enter a valid email address",
      "string.empty": "Email cannot be empty",
    }),
    otp: Joi.string().required().messages({
      "any.required": "OTP is required",
      "string.empty": "OTP cannot be empty",
    }),
    address: Joi.string().required().max(200).messages({
      "any.required": "Address is required",
      "string.empty": "Address cannot be empty",
      "string.max": "Address cannot exceed 200 characters",
    }),
    city: Joi.string().required().max(50).messages({
      "any.required": "City is required",
      "string.empty": "City cannot be empty",
      "string.max": "City name cannot exceed 50 characters",
    }),
    province: Joi.string().required().max(50).messages({
      "any.required": "City is required",
      "string.empty": "City cannot be empty",
      "string.max": "City name cannot exceed 50 characters",
    }),
    password: Joi.string()
      .min(8)
      .max(30)
      .pattern(new RegExp("^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$%^&*])"))
      .required()
      .messages({
        "string.base": "Password should be a text string",
        "string.empty": "Password is required",
        "string.min": "Password must be at least 8 characters long",
        "string.max": "Password cannot exceed 30 characters",
        "string.pattern.base":
          "Password must contain at least one lowercase letter, one uppercase letter, one number, and one special character",
        "any.required": "Password is required",
      }),
    referral_code: Joi.string().optional().allow("").max(20).messages({
      "string.max": "Referral code cannot exceed 20 characters",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.userRegister = (model) => {
  const schema = Joi.object({
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
    email: Joi.string().email().required().messages({
      "any.required": "Email is required",
      "string.email": "Please enter a valid email address",
      "string.empty": "Email cannot be empty",
    }),
    password: Joi.string()
      .min(8)
      .max(30)
      .pattern(new RegExp("^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$%^&*])"))
      .required()
      .messages({
        "string.base": "Password should be a text string",
        "string.empty": "Password is required",
        "string.min": "Password must be at least 8 characters long",
        "string.max": "Password cannot exceed 30 characters",
        "string.pattern.base":
          "Password must contain at least one lowercase letter, one uppercase letter, one number, and one special character",
        "any.required": "Password is required",
      }),
  }).unknown(false);

  return schema.validate(model);
};

exports.onboarding = (model) => {
  const schema = Joi.object({
    first_name: Joi.string().required().max(50).messages({
      "any.required": "First name is required",
      "string.empty": "First name cannot be empty",
      "string.max": "First name cannot exceed 50 characters",
    }),
    last_name: Joi.string().required().max(50).messages({
      "any.required": "Last name is required",
      "string.empty": "Last name cannot be empty",
      "string.max": "Last name cannot exceed 50 characters",
    }),
    username: Joi.string().required().max(50).messages({
      "any.required": "Username is required",
      "string.empty": "Username cannot be empty",
      "string.max": "Username cannot exceed 50 characters",
    }),
    phone: Joi.string()
      .pattern(/^[0-9]{10,15}$/)
      .required()
      .messages({
        "any.required": "Phone number is required",
        "string.pattern.base": "Please enter a valid phone number",
        "string.empty": "Phone number cannot be empty",
      }),
    country: Joi.string().required().max(100).messages({
      "any.required": "Country is required",
      "string.empty": "Country cannot be empty",
      "string.max": "Country cannot exceed 100 characters",
    }),
    preferred_job_categories: Joi.array()
      .items(Joi.string())
      .required()
      .messages({
        "any.required": "Preferred job categories are required",
        "array.base": "Preferred job categories must be an array",
      }),
    referral_code: Joi.string().optional().allow("").max(20).messages({
      "string.max": "Referral code cannot exceed 20 characters",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.sendOTP = (model) => {
  const schema = Joi.object({
    identifier: Joi.string().required().messages({
      "any.required": "Identifier is required",
      "string.empty": "Identifier cannot be empty",
    }),
    app: Joi.string().required().messages({
      "any.required": "App name is required",
      "string.empty": "App name cannot be empty",
    }),
    otp_type: Joi.string()
      .valid(
        "CREATE_ACCOUNT",
        "LOGIN",
        "RESET_PASSWORD",
        "CHANGE_EMAIL",
        "CHANGE_PHONE",
      )
      .required()
      .messages({
        "any.required": "OTP type is required",
        "any.only": "Invalid OTP type provided",
        "string.empty": "OTP type cannot be empty",
      }),
  }).unknown(false);

  return schema.validate(model);
};

exports.verifyOTP = (model) => {
  const schema = Joi.object({
    identifier: Joi.string().required().messages({
      "any.required": "Identifier is required",
      "string.empty": "Identifier cannot be empty",
    }),
    app: Joi.string().required().messages({
      "any.required": "App name is required",
      "string.empty": "App name cannot be empty",
    }),
    otp_type: Joi.string()
      .valid(
        "CREATE_ACCOUNT",
        "LOGIN",
        "RESET_PASSWORD",
        "CHANGE_EMAIL",
        "CHANGE_PHONE",
      )
      .required()
      .messages({
        "any.required": "OTP type is required",
        "any.only": "Invalid OTP type provided",
        "string.empty": "OTP type cannot be empty",
      }),
    otp: Joi.string().required().messages({
      "any.required": "OTP is required",
      "string.empty": "OTP cannot be empty",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.login = (model) => {
  const schema = Joi.object({
    identifier: Joi.string().required().messages({
      "any.required": "identifier is required.",
      "string.empty": "identifier cannot be empty.",
      "string.base": "identifier must be a string.",
    }),
    password: Joi.string()
      .min(8)
      .max(30)
      .pattern(new RegExp("^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$%^&*])"))
      .required()
      .messages({
        "string.base": "Password should be a text string",
        "string.empty": "Password is required",
        "string.min": "Password must be at least 8 characters long",
        "string.max": "Password cannot exceed 30 characters",
        "string.pattern.base":
          "Password must contain at least one lowercase letter, one uppercase letter, one number, and one special character",
        "any.required": "Password is required",
      }),
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
  }).unknown(false); // Strict mode - no additional properties allowed

  return schema.validate(model);
};

exports.changePassword = (model) => {
  const schema = Joi.object({
    // The current password is only checked against the stored one: older
    // passwords may predate today's strength rules, so no pattern here.
    current_password: Joi.string().max(100).required().messages({
      "string.base": "Password should be a text string",
      "string.empty": "Enter your current password",
      "any.required": "Enter your current password",
    }),
    new_password: Joi.string()
      .min(8)
      .max(30)
      .pattern(new RegExp("^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$%^&*])"))
      .required()
      .messages({
        "string.base": "Password should be a text string",
        "string.empty": "Password is required",
        "string.min": "Password must be at least 8 characters long",
        "string.max": "Password cannot exceed 30 characters",
        "string.pattern.base":
          "Password must contain at least one lowercase letter, one uppercase letter, one number, and one special character",
        "any.required": "Password is required",
      }),
  }).unknown(false); // Strict mode - no additional properties allowed

  return schema.validate(model);
};

exports.resetPassword = (model) => {
  const schema = Joi.object({
    email: Joi.string().email().required().messages({
      "any.required": "Email is required",
      "string.empty": "Email cannot be empty",
      "string.email": "Please enter a valid email address",
    }),
    otp: Joi.string().required().messages({
      "any.required": "OTP is required",
      "string.empty": "OTP cannot be empty",
    }),
    new_password: Joi.string()
      .min(8)
      .max(30)
      .pattern(new RegExp("^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[!@#$%^&*])"))
      .required()
      .messages({
        "string.base": "Password should be a text string",
        "string.empty": "Password is required",
        "string.min": "Password must be at least 8 characters long",
        "string.max": "Password cannot exceed 30 characters",
        "string.pattern.base":
          "Password must contain at least one lowercase letter, one uppercase letter, one number, and one special character",
        "any.required": "Password is required",
      }),
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
  }).unknown(false); // Strict mode - no additional properties allowed

  return schema.validate(model);
};

exports.setPasscode = (model) => {
  const schema = Joi.object({
    passcode: Joi.string()
      .length(6)
      .pattern(/^[0-9]+$/)
      .required()
      .messages({
        "string.base": "Passcode must be a string",
        "string.empty": "Passcode cannot be empty",
        "string.length": "Passcode must be exactly 6 digits",
        "string.pattern.base": "Passcode must contain only numbers",
        "any.required": "Passcode is required",
      }),
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
  }).unknown(false); // Strict mode - no additional properties allowed

  return schema.validate(model);
};

exports.setBiometric = (model) => {
  const schema = Joi.object({
    biometric: Joi.boolean()
      .required()
      .strict() // Prevents type coercion
      .messages({
        "boolean.base": "Biometric field must be a boolean",
        "any.required": "Biometric consent is required",
      }),
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
  }).unknown(false); // Strict mode - no additional properties allowed

  return schema.validate(model);
};

exports.authenticate = (data) => {
  const schema = Joi.object({
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),

    passcode: Joi.string().length(6).pattern(/^\d+$/).messages({
      "string.length": "Passcode must be exactly 6 digits",
      "string.pattern.base": "Passcode must contain only numbers",
    }),

    biometric: Joi.boolean().valid(true).messages({
      "boolean.base": "Biometric must be a boolean",
      "any.only": "Biometric must be set to true",
    }),
  })
    .xor("passcode", "biometric")
    .messages({
      "object.missing": "You must provide either a passcode or biometric",
      "object.xor": "Only one of passcode or biometric must be provided",
    });

  return schema.validate(data, { abortEarly: false });
};

exports.adminLogin = (model) => {
  const schema = Joi.object({
    identifier: Joi.string().required().messages({
      "any.required": "Email is required.",
      "string.empty": "Email cannot be empty.",
    }),
    password: Joi.string().required().messages({
      "any.required": "Password is required",
      "string.empty": "Password cannot be empty",
    }),
    token: Joi.string()
      .length(6)
      .pattern(/^[0-9]+$/)
      .messages({
        "string.length": "Token must be exactly 6 digits",
        "string.pattern.base": "Token must contain only numbers",
      }),
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.userLogin = exports.login;

exports.OTP = (model) => {
  const schema = Joi.object({
    email: Joi.string().required().email().messages({
      "any.required": "Email address is required.",
      "string.empty": "Email address is required.",
      "string.email": "Please provide a valid email address.",
    }),
    verification_code: Joi.string().min(6).max(6).required().messages({
      "any.required": "Please provide your 6-digit verification code.",
      "string.empty": "Please provide your 6-digit verification code.",
      "string.min": "Invalid verification code.",
      "string.max": "Invalid verification code.",
    }),
  }).unknown(true);
  return schema.validate(model);
};

exports.advertiserOnboarding = (model) => {
  const schema = Joi.object({
    first_name: Joi.string().required().max(50).messages({
      "any.required": "First name is required",
      "string.empty": "First name cannot be empty",
      "string.max": "First name cannot exceed 50 characters",
    }),
    last_name: Joi.string().required().max(50).messages({
      "any.required": "Last name is required",
      "string.empty": "Last name cannot be empty",
      "string.max": "Last name cannot exceed 50 characters",
    }),
    username: Joi.string().required().max(50).messages({
      "any.required": "Username is required",
      "string.empty": "Username cannot be empty",
      "string.max": "Username cannot exceed 50 characters",
    }),
    phone: Joi.string()
      .pattern(/^[0-9]{10,15}$/)
      .required()
      .messages({
        "any.required": "Phone number is required",
        "string.pattern.base": "Please enter a valid phone number",
        "string.empty": "Phone number cannot be empty",
      }),
    country: Joi.string().required().max(100).messages({
      "any.required": "Country is required",
      "string.empty": "Country cannot be empty",
      "string.max": "Country cannot exceed 100 characters",
    }),
    account_identifier: Joi.string()
      .valid("Individual", "Organization")
      .required()
      .messages({
        "any.required": "Account identifier is required",
        "any.only":
          "Account identifier must be either Individual or Organization",
      }),
    referral_code: Joi.string().optional().allow("").max(20).messages({
      "string.max": "Referral code cannot exceed 20 characters",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.forgotPassword = exports.resendOTP;

exports.oauthLogin = (model) => {
  const schema = Joi.object({
    provider: Joi.string().valid("google", "facebook").optional().messages({
      "any.only": "Provider must be google or facebook",
    }),
    token: Joi.string().trim().optional().messages({
      "string.empty": "OAuth token cannot be empty",
    }),
    firebase_token: Joi.string().trim().optional().messages({
      "string.empty": "Firebase token cannot be empty",
    }),
    app: Joi.string().required().messages({
      "any.required": "App identifier is required",
      "string.empty": "App identifier cannot be empty",
    }),
  })
    .or("token", "firebase_token")
    .with("token", "provider")
    .unknown(false);

  return schema.validate(model);
};

exports.claimBonus = (model) => {
  const schema = Joi.object({
    amount: Joi.number().positive().required().messages({
      "any.required": "Amount is required",
      "number.positive": "Amount must be greater than 0",
      "number.base": "Amount must be a number",
    }),

    percentage: Joi.number().positive().required().messages({
      "any.required": "Percentage is required",
      "number.positive": "Percentage must be greater than 0",
      "number.base": "Percentage must be a number",
    }),

    user_id: Joi.string().required().messages({
      "any.required": "User ID is required",
      "string.empty": "User ID cannot be empty",
    }),
  }).unknown(true);

  return schema.validate(model);
};
