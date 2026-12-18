const router = require("express").Router();
const { isLoggedInAdmin } = require("../../middleware/auth");
const settingsController = require("../../controllers/settings");

router.get("/", isLoggedInAdmin, settingsController.read);
router.patch("/:id", isLoggedInAdmin, settingsController.update);

module.exports = router;
