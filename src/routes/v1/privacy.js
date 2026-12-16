// Personal data rights (NDPA): download my data; delete/correct/object requests.
const router = require("express").Router();
const { isLoggedIn } = require("../../middleware/auth");
const c = require("../../controllers/phase8");

router.get("/me/export", isLoggedIn, c.exportMine);
router.get("/me/requests", isLoggedIn, c.myRequests);
router.post("/me/requests", isLoggedIn, c.requestMine);

module.exports = router;
