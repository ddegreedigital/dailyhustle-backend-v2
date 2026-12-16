const router = require("express").Router();
const { isLoggedInAdvertiser, isLoggedIn } = require("../../middleware/auth");
const transactionController = require("../../controllers/transactions");
const { inWorkspace } = require("../../middleware/workspace");
const userTransactionController = require("../../controllers/transactions/users");

// Advertiser transaction routes
router.get("/advertisers", isLoggedInAdvertiser, inWorkspace("wallet.view"), transactionController.readAll);
router.get(
  "/advertisers/:id",
  isLoggedInAdvertiser,
  inWorkspace("wallet.view"),
  transactionController.readSingle,
);
router.get(
  "/advertisers/stats/total-spent",
  isLoggedInAdvertiser,
  inWorkspace("wallet.view"),
  transactionController.getTotalSpent,
);

// User transaction routes
router.get("/users", isLoggedIn, userTransactionController.readAll);
router.get("/users/:id", isLoggedIn, userTransactionController.readSingle);

module.exports = router;
