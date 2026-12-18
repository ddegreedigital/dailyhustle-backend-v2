const Joi = require("joi");

exports.sendDirect = (data) => {
  const schema = Joi.object({
    title: Joi.string().required().messages({
      "string.empty": "Title is required",
      "any.required": "Title is required",
    }),
    description: Joi.string().required().messages({
      "string.empty": "Description is required",
      "any.required": "Description is required",
    }),
    target_app: Joi.string().valid("Worker", "Employer").required().messages({
      "any.only": "Target app must be either Worker or Employer",
      "any.required": "Target app is required",
    }),
    notification_type: Joi.array()
      .items(Joi.string().valid("Email", "Inapp", "Push", "SMS"))
      .min(1)
      .required()
      .messages({
        "array.min": "At least one notification type must be selected",
        "any.required": "Notification type is required",
      }),
    recipient_ids: Joi.array().items(Joi.string()).min(1).required().messages({
      "array.min": "At least one recipient must be selected",
      "any.required": "Recipients are required",
    }),
  });

  return schema.validate(data);
};
