const Joi = require("joi");

exports.create = (model) => {
  const schema = Joi.object({
    title: Joi.string().trim().required().messages({
      "any.required": "Task title is required.",
      "string.empty": "Task title cannot be empty.",
      "string.base": "Task title must be a string.",
    }),

    description: Joi.string().trim().required().messages({
      "any.required": "Task description is required.",
      "string.empty": "Task description cannot be empty.",
      "string.base": "Task description must be a string.",
    }),

    category: Joi.string().trim().required().messages({
      "any.required": "Category is required.",
      "string.empty": "Category cannot be empty.",
      "string.base": "Category must be a string.",
    }),

    sub_category: Joi.string().trim().required().messages({
      "any.required": "Sub category is required.",
      "string.empty": "Sub category cannot be empty.",
      "string.base": "Sub category must be a string.",
    }),

    instructions: Joi.string().trim().required().messages({
      "any.required": "Instructions are required.",
      "string.empty": "Instructions cannot be empty.",
      "string.base": "Instructions must be a string.",
    }),

    country: Joi.string().trim().required().messages({
      "any.required": "Country is required.",
      "string.empty": "Country cannot be empty.",
      "string.base": "Country must be a string.",
    }),

    review_type: Joi.string().valid("Closed", "Open").optional().messages({
      "any.only": "Review type must be either 'Closed' or 'Open'.",
      "string.base": "Review type must be a string.",
    }),

    closed_review_options: Joi.when("review_type", {
      is: "Closed",
      then: Joi.array()
        .items(
          Joi.string().trim().required().messages({
            "string.base": "Each review option must be a string.",
            "any.required": "Review options cannot be empty strings.",
          })
        )
        .min(1)
        .required()
        .messages({
          "array.base": "Closed review options must be an array of strings.",
          "array.min":
            "At least one review option is required for closed review type.",
          "any.required":
            "Closed review options are required when review type is 'Closed'.",
        }),
      otherwise: Joi.optional(),
    }),

    reward: Joi.object({
      currency: Joi.string()
        .valid("NGN", "USD", "GBP", "EUR") // add more if needed
        .default("NGN")
        .messages({
          "any.only": "Currency must be one of: NGN, USD, GBP, EUR.",
          "string.base": "Currency must be a string.",
        }),

      amount: Joi.number().positive().required().messages({
        "number.base": "Reward amount must be a number.",
        "number.positive": "Reward amount must be greater than 0.",
        "any.required": "Reward amount is required.",
      }),

      amount_per_worker: Joi.number().positive().optional().messages({
        "number.base": "Amount per worker must be a number.",
        "number.positive": "Amount per worker must be greater than 0.",
      }),
    })
      .required()
      .messages({
        "object.base":
          "Reward must be an object containing currency and amount.",
        "any.required": "Reward information is required.",
      }),

    slots: Joi.object({
      max: Joi.number().integer().min(0).required().messages({
        "any.required": "Slots max is required.",
        "number.base": "Slots max must be a number.",
        "number.integer": "Slots max must be an integer.",
        "number.min": "Slots max cannot be negative.",
      }),

      // user should NOT send this, but Joi can allow (just ignore)
      used: Joi.forbidden(),
    })
      .default((parent) => ({ max: parent.slots?.max, used: 0 }))
      .messages({
        "object.base": "Slots must be an object.",
      }),

    is_screenshot_required: Joi.boolean().required().messages({
      "any.required": "is_screenshot_required is required.",
      "boolean.base": "is_screenshot_required must be a boolean.",
    }),

    approval: Joi.object({
      num_days: Joi.number().integer().min(0).optional().messages({
        "number.base": "Approval num_days must be a number.",
        "number.integer": "Approval num_days must be an integer.",
        "number.min": "Approval num_days cannot be negative.",
      }),
      mode: Joi.string().valid("Self", "Platform").optional().messages({
        "any.only": "Approval mode must be either 'Self' or 'Platform'.",
        "string.base": "Approval mode must be a string.",
      }),
    })
      .optional()
      .messages({
        "object.base": "Approval must be an object.",
      }),

    attachment: Joi.array().items(Joi.string().uri()).optional().messages({
      "array.base": "Attachment must be an array.",
      "string.uri": "Each attachment must be a valid URI.",
    }),

    task_site: Joi.string().trim().required().messages({
      "any.required": "Task site is required.",
      "string.empty": "Task site cannot be empty.",
      "string.base": "Task site must be a string.",
    }),
  }).unknown(true);

  return schema.validate(model, { abortEarly: false });
};
