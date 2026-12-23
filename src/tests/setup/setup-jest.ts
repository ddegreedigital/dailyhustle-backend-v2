const { connectDB, disconnectDB } = require("../helpers/index");

const testPath =
  (typeof expect !== "undefined" && expect.getState?.().testPath) || "";
const needsSharedDb =
  !testPath ||
  (!/\.unit\.test\.ts$/.test(testPath) && !/sharp\.test\.ts$/.test(testPath)) ||
  /referral\.unit\.test\.ts$/.test(testPath);

if (needsSharedDb) {
  beforeAll(async () => {
    await connectDB();
  }, 120000);

  afterAll(async () => {
    await disconnectDB();
  });
}
