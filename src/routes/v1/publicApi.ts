/**
 * Employer API (x-api-key). Keys are made on the employer app's API page.
 * Each route needs the scope shown.
 */
const router = require("express").Router();
const { requireScope } = require("../../middleware/apiKey");
const c = require("../../controllers/employerExtras");

router.get("/campaigns", requireScope("campaigns:read"), c.apiCampaigns);
router.get("/campaigns/:id", requireScope("campaigns:read"), c.apiCampaign);
router.post("/campaigns", requireScope("campaigns:write"), c.apiCreateCampaign);
router.get("/campaigns/:id/submissions", requireScope("submissions:read"), c.apiSubmissions);
router.post("/submissions/:id/review", requireScope("submissions:review"), c.apiReview);

module.exports = router;
