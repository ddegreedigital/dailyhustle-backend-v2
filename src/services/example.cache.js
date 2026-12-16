// services/ExampleService.js

const BaseCachedService = require("./base.cache");
const { exampleModel } = require("../models");
const validation = require("./validations/examples");

class ExampleCachedService extends BaseCachedService {
  constructor() {
    super({
      model: exampleModel,
      validation,
      redisPrefix: "examples", // Optional: overrides default model name prefix
    });
  }

  // You can override base methods or add custom ones here if needed
}

module.exports = new ExampleCachedService();
