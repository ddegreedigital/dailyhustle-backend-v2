const Joi = require("joi");


exports.create = (model => {
    const schema = Joi.object({
        task_id: Joi.string().required(),
    }).unknown(true);

    return schema.validate(model);
})

exports.update = (model) => {
  const schema = Joi.object({
    src: Joi.string().trim().required().messages({
      "any.required": "Task description is required.",
      "string.empty": "Task description cannot be empty.",
    }),
  }).unknown(true);

  return schema.validate(model, { abortEarly: false });
};


exports.updateStatus = (model) => {
  const schema = Joi.object({
    approval_status: Joi.string().trim().valid("pending", "approved", "rejected", "resubmit").required().messages({
      "any.required": "Approval status is required.",
      "string.empty": "Approval status cannot be empty.",
      "any.only": "Approval status must be one of: pending, approved, rejected, resubmit",
    }),
  }).unknown(true);

  return schema.validate(model, { abortEarly: false });
};

exports.bulkApprove = (model) => {
  const schema = Joi.object({
    task_proof_ids: Joi.array()
      .items(Joi.string().trim())
      .min(1)
      .required()
      .messages({
        "array.min": "At least one submission must be selected.",
        "any.required": "Submission list is required.",
      }),
  }).unknown(true);

  return schema.validate(model, { abortEarly: false });
};