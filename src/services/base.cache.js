// services/BaseService.js

const { AppError } = require("../middleware/error");
const { redisClient, redisCache } = require("../models/db/redis");
const { asyncLibWrapper } = require("../utils/wrappers");

class BaseCachedService {
  constructor({ model, validation, redisPrefix }) {
    this.model = model;
    this.validation = validation;
    this.redisPrefix = redisPrefix || model.modelName.toLowerCase();
  }

  /**
   * Build Redis cache key
   */
  _getCacheKey(id) {
    return `${this.redisPrefix}:${id}`;
  }

  /**
   * Get a single record with Redis caching
   */
  readSingle = asyncLibWrapper(async (params) => {
    const { id } = params;
    const cacheKey = this._getCacheKey(id);

    const fetchFromDB = async () => {
      const record = await this.model.findById(id);
      if (!record) throw new AppError(404, "Record not found.");
      return record;
    };

    return redisCache(cacheKey, fetchFromDB);
  });

  /**
   * Update a record and update Redis cache if key exists
   */
  update = asyncLibWrapper(async (params, selectFields = null) => {
    const { error } = this.validation.update(params);
    if (error) throw new AppError(400, error.details[0].message);

    const id = params.id;
    const cacheKey = this._getCacheKey(id);

    const existing = await this.readSingle({ id });

    const updated = await this.model.findByIdAndUpdate(
      existing._id,
      { $set: params },
      { new: true }
    );

    if (!updated) throw new AppError(500, "Internal server error.");

    // Update cache only if key exists
    await redisClient.SET(cacheKey, JSON.stringify(updated), {
      XX: true,
    });

    if (selectFields) {
      return updated.select(selectFields);
    }

    return updated;
  });
}

module.exports = BaseCachedService;
