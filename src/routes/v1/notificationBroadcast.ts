const router = require("express").Router();
const { isLoggedInAdmin } = require("../../middleware/auth");
const notificationBroadcastController = require("../../controllers/notificationBroadcast");

router.post("/", isLoggedInAdmin, notificationBroadcastController.create);
router.get("/", isLoggedInAdmin, notificationBroadcastController.read);
router.get("/:id", isLoggedInAdmin, notificationBroadcastController.readSingle);
router.patch("/:id", isLoggedInAdmin, notificationBroadcastController.update);
router.delete("/:id", isLoggedInAdmin, notificationBroadcastController.delete);

module.exports = router;
