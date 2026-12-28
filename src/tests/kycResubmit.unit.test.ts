/** ID checks: a worker sends again only after a rejection; a rejection always says why. */
jest.mock("../models", () => {
  const mk = () => ({ findById: jest.fn(), findOne: jest.fn(async () => null), findByIdAndUpdate: jest.fn(), updateOne: jest.fn() });
  return { userModel: mk(), walletModel: mk(), transactionModel: mk(), bonusModel: mk() };
});
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/rollingJacket", () => ({}));
jest.mock("../thirdParty/paystack", () => ({}));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
const M = require("../models");
const users = require("../services/users");
const ID = "64b000000000000000000001";
const kycBody = { full_name: "Ada Okafor", DOB: "1990-01-01", identification_number: "12345678901", residential_address: "Ikeja", id_src: "https://x/id.png" };
const q = (v: unknown) => {
  const p = Promise.resolve(v) as Promise<unknown> & Record<string, () => unknown>;
  p.select = () => p; p.lean = () => p;
  return p;
};

beforeEach(() => jest.clearAllMocks());

test.each([["approved", { is_approved: true, status: "approved" }, /already verified/], ["submitted", { is_approved: false, status: "submitted" }, /being checked/]])("an ID that is %s can't be sent again", async (_n, kyc, msg) => {
  M.userModel.findById.mockReturnValue(q({ _id: ID, kyc }));
  await expect(users.update({ kyc: kycBody }, { _id: "64b0000000000000000000aa" })).rejects.toThrow(msg);
  expect(M.userModel.findByIdAndUpdate).not.toHaveBeenCalled();
});

test("rejecting an ID needs a reason, and the status really says rejected", async () => {
  M.userModel.findById.mockResolvedValue({ _id: ID, kyc: { full_name: "Ada", status: "submitted" } });
  await expect(users.updateKYCStatus({ user_id: ID, is_approved: false })).rejects.toThrow(/reason/);
  M.userModel.findByIdAndUpdate.mockResolvedValue({ _id: ID, kyc: {} });
  await users.updateKYCStatus({ user_id: ID, is_approved: false, rejection_reason: "Photo is blurred" }).catch(() => {});
  const set = M.userModel.findByIdAndUpdate.mock.calls[0][1].$set;
  expect(set).toMatchObject({ "kyc.status": "rejected", "kyc.is_approved": false, "kyc.rejection_reason": "Photo is blurred" });
});
