const { AppError } = require("../middleware/error");
const { asyncLibWrapper } = require("../utils/wrappers");
const { listToCsv } = require("../utils/listToCsv");
const helpers = require("../utils/helpers");

interface BaseModelQuery {
  select: (fields: unknown) => BaseModelQuery & Promise<unknown> & { lean: () => Promise<unknown> };
  lean: () => Promise<unknown>;
  then: Promise<unknown>["then"];
}

interface BaseModelLike {
  create: (params: unknown) => Promise<Record<string, unknown>>;
  aggregate: (pipeline: unknown[]) => Promise<unknown[]>;
  findById: (id: unknown) => BaseModelQuery;
  findByIdAndUpdate: (id: unknown, update: Record<string, unknown>, opts?: Record<string, unknown>) => BaseModelQuery;
  findByIdAndDelete: (id: unknown) => BaseModelQuery;
  findOne?: (query: Record<string, unknown>) => BaseModelQuery;
  find?: (query: Record<string, unknown>) => BaseModelQuery;
  updateOne?: (query: Record<string, unknown>, update: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>;
  updateMany?: (query: Record<string, unknown>, update: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>;
  countDocuments?: (query: Record<string, unknown>) => Promise<number>;
}

interface BaseValidationLike {
  create: (params: unknown) => { error?: { details: Array<{ message: string }> } };
  update: (params: unknown) => { error?: { details: Array<{ message: string }> } };
}

class BaseService {
  model: BaseModelLike;
  validation: BaseValidationLike;

  constructor(model, validation) {
    this.model = model;
    this.validation = validation;
  }

  create = asyncLibWrapper(async (params) => {
    const { error } = this.validation.create(params);
    if (error) throw new AppError(400, error.details[0].message);

    const doc = await this.model.create(params);
    if (!doc) throw new AppError(500, "Internal server error.");
    return doc;
  });

  read = asyncLibWrapper(async (params: { pageNo?: number | string; limitNo?: number | string; filter?: string; order?: number | string; fromDate?: string | Date; toDate?: string | Date; search?: string; download?: unknown; projection?: Record<string, unknown>; groupBy?: string | string[]; [key: string]: unknown } = {}) => {
    const {
      pageNo,
      limitNo,
      filter = "createdAt",
      order = "-1",
      fromDate,
      toDate,
      search,
      download,
      projection,
      groupBy,
      ...restParams
    } = params;

    const mappedParams = this._mapQueryFields(restParams);

    const query = {
      ...this._getDefaultQuery(),
      ...(helpers.buildDateRangeQuery(fromDate, toDate) && {
        createdAt: helpers.buildDateRangeQuery(fromDate, toDate),
      }),
      ...(() => {
        const entries = Object.entries(mappedParams).filter(
          ([, v]) => typeof v !== "undefined"
        );
        const filteredEntries = entries.filter(([key]) => key !== "columns");
        return Object.fromEntries(filteredEntries);
      })(),
    };

    const finalProjection = projection || this._getProjectionFields(download);
    
    const pipeline = [
      ...(this._getLookups as (p: unknown) => unknown[])(params), // 👈 Insert dynamic lookups here
      { $match: query },
      helpers.getSortOptions(filter, order),
      { $project: finalProjection },
    ];

    if (search) pipeline.push(this._buildSearchStage(search));

    // ✅ Dynamic Grouping
    if (groupBy) {
      const groupFields = Array.isArray(groupBy) ? groupBy : [groupBy];

      pipeline.push({
        $group: {
          _id: groupFields.reduce((acc, field) => {
            acc[field] = `$${field}`;
            return acc;
          }, {}),
          doc: { $first: "$$ROOT" }, // Use first doc in each group
        },
      });

      // Replace the grouped doc as root
      pipeline.push({
        $replaceRoot: { newRoot: "$doc" },
      });
    }

    if (download) return listToCsv(params, this.model, pipeline);

    const data = await this.model.aggregate([
      ...pipeline,
      ...helpers.buildPaginationStages(pageNo, limitNo),
    ]);
    
    return data;
  });

  readSingle = asyncLibWrapper(async ({ id }, selectFields = null) => {
    const doc = await this.model.findById(id).select(selectFields).lean();
    if (!doc) throw new AppError(404, "Record not found.");
    return doc;
  });

  update = asyncLibWrapper(async (params, selectFields = null) => {
    const { error } = this.validation.update(params);
    if (error) throw new AppError(400, error.details[0].message);

    const doc = await this.model.findById(params.id);
    if (!doc) throw new AppError(404, "Record not found.");

    const update_query = this.model.findByIdAndUpdate(
      params.id,
      { $set: params },
      { new: true }
    );

    // Apply select fields if provided
    if (selectFields) {
      update_query.select(selectFields);
    }

    const updated = await update_query;

    if (!updated) throw new AppError(500, "Internal server error.");

    return updated;
  });

  delete = asyncLibWrapper(async ({ id }, selectFields = null) => {
    const doc = await this.model.findById(id);
    if (!doc) throw new AppError(404, "Record not found.");

    const deleted = await this.model.findByIdAndDelete(id).select(selectFields);
    if (!deleted) throw new AppError(500, "Internal server error.");
    return deleted;
  });

  _buildSearchStage(searchTerm) {
    const searchRegex = new RegExp(helpers.escapeRegex(searchTerm), "i");
    return {
      $match: {
        $or: [
          { name: searchRegex },
          { email: searchRegex },
          { role: searchRegex },
          { status: searchRegex },
        ],
      },
    };
  }

  _getProjectionFields(download) {
    return {
      date: download
        ? {
            $dateToString: {
              date: "$createdAt",
              format: "%d-%m-%Y %H:%M",
            },
          }
        : "$createdAt",
      title: 1,
      description: 1,
      user_id: 1,
    };
  }

  _getLookups() {
    return []; // By default, no lookups
  }

  _getDefaultQuery() {
    return {
      is_deleted: false,
      is_archived: false,
    };
  }

  _mapQueryFields(params) {
    // By default no mapping
    return params;
  }
}

module.exports = BaseService;
