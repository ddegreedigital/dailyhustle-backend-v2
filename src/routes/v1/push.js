const router = require("express").Router();
const { isLoggedIn } = require("../../middleware/auth");
const push = require("../../controllers/push");

router.get("/key", push.key);
router.post("/subscribe", isLoggedIn, push.subscribe);
router.post("/unsubscribe", isLoggedIn, push.unsubscribe);
router.post("/test", isLoggedIn, push.test);

module.exports = router;
