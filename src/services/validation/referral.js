const Joi = require("joi");

exports.requestReferralCode = (model) => {
  const schema = Joi.object({
    target: Joi.number().integer().positive().required().messages({
      "any.required": "Target is required",
      "number.base": "Target must be a number",
      "number.integer": "Target must be an integer",
      "number.positive": "Target must be greater than 0",
    }),
  }).unknown(true);

  return schema.validate(model);
};
