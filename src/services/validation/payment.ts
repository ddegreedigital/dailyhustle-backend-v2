const Joi = require("joi");

const initializePayment = (data) => {
  const schema = Joi.object({
    amount: Joi.number().min(100).max(5000000).required().messages({
      "number.min": "Minimum amount is ₦100",
      "number.max": "For more than ₦5,000,000, use a bank transfer invoice from the Wallet page.",
      "any.required": "Amount is required",
    }),
  });

  return schema.validate(data);
};

module.exports = {
  initializePayment,
};