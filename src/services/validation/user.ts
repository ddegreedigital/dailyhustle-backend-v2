const Joi = require("joi");

exports.update = (model) => {
  const schema = Joi.object({
    first_name: Joi.string().optional().messages({
      "string.base": "first name must be a string.",
    }),
    last_name: Joi.string().optional().messages({
      "string.base": "first name must be a string.",
    }),
    email: Joi.string().email().optional().messages({
      "string.email": "Please enter a valid email address",
      "string.empty": "Email cannot be empty",
    }),
    phone: Joi.string()
      .pattern(/^[0-9]{10,15}$/)
      .messages({
        "string.pattern.base": "Please enter a valid phone number",
        "string.empty": "Phone number cannot be empty",
      }),
    photo: Joi.string().optional().messages({
      "string.base": "Photo must be a string.",
    }),
    kyc: Joi.object({
      full_name: Joi.string().optional().messages({
        "string.base": "KYC full name must be a string.",
      }),
      DOB: Joi.date().optional().messages({
        "date.base": "KYC DOB must be a valid date.",
      }),
      identification_number: Joi.string().optional().messages({
        "string.base": "KYC identification number must be a string.",
      }),
      residential_address: Joi.string().optional().messages({
        "string.base": "KYC residential address must be a string.",
      }),
      id_src: Joi.string().optional().messages({
        "string.base": "KYC id_src must be a string.",
      }),
    }),
  }).unknown(true);

  return schema.validate(model);
};

exports.addBankAccount = (model) => {
  const schema = Joi.object({
    bank_name: Joi.string().required().max(100).messages({
      "any.required": "Bank name is required",
      "string.empty": "Bank name cannot be empty",
      "string.max": "Bank name cannot exceed 100 characters",
    }),
    bank_code: Joi.string().required().messages({
      "any.required": "Bank code is required",
      "string.empty": "Bank code cannot be empty",
    }),
    account_number: Joi.string().pattern(/^[0-9]{10}$/).required().messages({
      "any.required": "Account number is required",
      "string.pattern.base": "Account number must be exactly 10 digits",
      "string.empty": "Account number cannot be empty",
    }),
    account_name: Joi.string().required().max(100).messages({
      "any.required": "Account name is required",
      "string.empty": "Account name cannot be empty",
      "string.max": "Account name cannot exceed 100 characters",
    }),
    is_default: Joi.boolean().optional().messages({
      "boolean.base": "is_default must be a boolean",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.setDefaultAccount = (model) => {
  const schema = Joi.object({
    account_id: Joi.string().required().messages({
      "any.required": "Account ID is required",
      "string.empty": "Account ID cannot be empty",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.removeBankAccount = (model) => {
  const schema = Joi.object({
    account_id: Joi.string().required().messages({
      "any.required": "Account ID is required",
      "string.empty": "Account ID cannot be empty",
    }),
    password: Joi.string().required().messages({
      "any.required": "Password is required for security",
      "string.empty": "Password cannot be empty",
    }),
  }).unknown(false);

  return schema.validate(model);
};

exports.withdrawal = (model) => {
  const schema = Joi.object({
    amount: Joi.number().positive().required().messages({
      "any.required": "Amount is required",
      "number.positive": "Amount must be greater than 0",
    }),
    account_id: Joi.string().optional().messages({
      "string.empty": "Account ID cannot be empty",
    }),
    currency: Joi.string().valid("NGN", "USD", "GBP", "EUR", "GHS", "KES").optional(),
    payee: Joi.string().max(120).optional(),
  }).unknown(false);

  return schema.validate(model);
};

exports.saveBankInfo = exports.addBankAccount;

exports.verifyAccount = (model) => {
  const schema = Joi.object({
    account_number: Joi.string().pattern(/^[0-9]{10}$/).required().messages({
      "any.required": "Account number is required",
      "string.pattern.base": "Account number must be exactly 10 digits",
      "string.empty": "Account number cannot be empty",
    }),
    bank_code: Joi.string().required().messages({
      "any.required": "Bank code is required",
      "string.empty": "Bank code cannot be empty",
    }),
  }).unknown(false);

  return schema.validate(model);
};
