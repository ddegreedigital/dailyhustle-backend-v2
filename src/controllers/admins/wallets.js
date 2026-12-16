const { walletModel } = require("../../models");
const { asyncLibWrapper } = require("../../utils/wrappers");

const getAdminWallet = asyncLibWrapper(async (req, res) => {
  const adminWallet = await walletModel.findOne({ account: "Admin" });

  res.status(200).json({
    status_code: 200,
    message: "Admin wallet retrieved successfully",
    data: {
      balance: adminWallet.balance,
      currency: adminWallet.currency,
    },
  });
});

module.exports = {
  getAdminWallet,
};