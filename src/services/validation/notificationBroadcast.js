const Joi = require("joi");

exports.create = (data) => {
  const schema = Joi.object({
    title: Joi.string().required().messages({
      "string.empty": "Broadcast title is required",
      "any.required": "Broadcast title is required",
    }),
    message: Joi.string().required().messages({
      "string.empty": "Message is required",
      "any.required": "Message is required",
    }),
    target_app: Joi.array()
      .items(Joi.string().valid("Worker", "Employer"))
      .min(1)
      .required()
      .messages({
        "array.min": "At least one target app must be selected",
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
    scheduling_strategy: Joi.string()
      .valid(
        "Once",
        "Every Day",
        "Every New Week",
        "Every Monday",
        "Every Tuesday",
        "Every Wednesday",
        "Every Thursday",
        "Every Friday",
        "Every Saturday",
        "Every Sunday",
        "Every X Days",
        "Every New Month",
      )
      .required()
      .messages({
        "any.required": "Scheduling strategy is required",
      }),
    interval_days: Joi.number()
      .min(1)
      .when("scheduling_strategy", {
        is: "Every X Days",
        then: Joi.required().messages({
          "any.required":
            "Interval days is required for 'Every X Days' strategy",
          "number.min": "Interval days must be at least 1",
        }),
        otherwise: Joi.optional(),
      }),
  });

  return schema.validate(data);
};

exports.update = (data) => {
  const schema = Joi.object({
    id: Joi.string().required(),
    title: Joi.string().optional(),
    message: Joi.string().optional(),
    target_app: Joi.array()
      .items(Joi.string().valid("Worker", "Employer"))
      .optional(),
    notification_type: Joi.array()
      .items(Joi.string().valid("Email", "Inapp", "Push", "SMS"))
      .optional(),
    scheduling_strategy: Joi.string()
      .valid(
        "Once",
        "Every Day",
        "Every New Week",
        "Every Monday",
        "Every Tuesday",
        "Every Wednesday",
        "Every Thursday",
        "Every Friday",
        "Every Saturday",
        "Every Sunday",
        "Every X Days",
        "Every New Month",
      )
      .optional(),
    interval_days: Joi.number().min(1).optional(),
    status: Joi.string().valid("Scheduled", "Active", "Ended").optional(),
    is_active: Joi.boolean().optional(),
  });

  return schema.validate(data);
};
