const router = require("express").Router();
const { isLoggedIn, isLoggedInAdvertiser } = require("../../middleware/auth");
const trailController = require("../../controllers/trails");
const advertiser = require("../../controllers/trails/advertiser");

// Advertiser routes
router.get("/advertisers", isLoggedInAdvertiser, advertiser.read);

// Trail routes
router.get("/", isLoggedIn, trailController.read);

module.exports = router;
