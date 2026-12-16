const Joi = require("joi");

const rollingJacket = Joi.object({
  is_enabled: Joi.boolean().messages({
    "boolean.base": "Rolling jacket enabled must be true or false.",
  }),
  target_rolls: Joi.number().integer().min(1).messages({
    "number.base": "Rolling jacket target must be a number.",
    "number.integer": "Rolling jacket target must be a whole number.",
    "number.min": "Rolling jacket target must be at least 1.",
  }),
});

const minimumWithdrawal = Joi.number().min(0).messages({
  "number.base": "Minimum withdrawal must be a number.",
  "number.min": "Minimum withdrawal cannot be negative.",
});

exports.create = (model) => {
  const schema = Joi.object({
    worker_signup_bonus: Joi.number().required().messages({
      "any.required": "Worker signup bonus is required.",
      "number.empty": "Worker signup bonus cannot be empty.",
      "number.base": "Worker signup bonus must be a number.",
    }),
    minimum_withdrawal: minimumWithdrawal,
    rolling_jacket: rollingJacket,
  }).unknown(true);

  return schema.validate(model, { abortEarly: false });
};

// Updates are partial: the admin settings screen saves one card at a time, so
// requiring every field here would make editing the jacket clear the bonus.
exports.update = (model) => {
  const schema = Joi.object({
    worker_signup_bonus: Joi.number().messages({
      "number.empty": "Worker signup bonus cannot be empty.",
      "number.base": "Worker signup bonus must be a number.",
    }),
    minimum_withdrawal: minimumWithdrawal,
    minimum_spend: Joi.number().min(50).messages({ "number.min": "The minimum for other options must be at least 50." }),
    payout_fx: Joi.object({ USD: Joi.number().positive(), GBP: Joi.number().positive(), EUR: Joi.number().positive(), GHS: Joi.number().positive(), KES: Joi.number().positive() }),
    fx_fee_pct: Joi.number().min(0).max(10).messages({ "number.max": "The conversion fee can't be above 10%." }),
    vat_pct: Joi.number().min(0).max(25),
    ai_proof_check: Joi.boolean(),
    funding_bank: Joi.object({ bank_name: Joi.string().allow("").max(80), account_name: Joi.string().allow("").max(120), account_number: Joi.string().allow("").pattern(/^\d{0,20}$/) }),
    review_deadline_days: Joi.number().integer().min(1).max(14).messages({ "number.min": "Give employers at least 1 day to review.", "number.max": "Employers can't take more than 14 days to review." }),
    rolling_jacket: rollingJacket,
  })
    .or("worker_signup_bonus", "minimum_withdrawal", "rolling_jacket", "minimum_spend", "payout_fx", "fx_fee_pct", "review_deadline_days", "vat_pct", "funding_bank", "ai_proof_check")
    .messages({
      "object.missing": "No setting was provided to update.",
    })
    .unknown(true);

  return schema.validate(model, { abortEarly: false });
};
