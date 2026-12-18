// Public: current policies and terms, for the worker and employer apps.
const router = require("express").Router();
const c = require("../../controllers/adminTools");

router.get("/:slug", c.legalPublic);

module.exports = router;
