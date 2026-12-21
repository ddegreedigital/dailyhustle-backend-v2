const paymentService = require("../../services/payments");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const initializePayment = asyncControllerWrapper(async (req, res) => {
  const { amount } = req.body || {};
  const advertiser_id = req.user.currentUser._id;

  // Validate input
  const validation = require("../../services/validation/payment");
  const { error } = validation.initializePayment({ amount });
  if (error) {
    return res.status(400).json({
      status_code: 400,
      message: error.details[0].message,
    });
  }

  const result = await paymentService.initializePayment({ advertiser_id, amount });

  res.status(200).json({
    status_code: 200,
    message: "Payment initialized successfully",
    data: result,
  });
});

const verifyPayment = asyncControllerWrapper(async (req, res) => {
  const { reference } = req.params;
  const advertiser_id = req.user?.currentUser?._id;

  const result = await paymentService.verifyPayment({ reference, advertiser_id });

  res.status(200).json({
    status_code: 200,
    message: result.message,
    data: result.transaction,
  });
});

const handleWebhook = asyncControllerWrapper(async (req, res) => {
  const signature = req.headers["x-paystack-signature"];
  const payload = req.body;

  await paymentService.handleWebhook(payload, signature, req.rawBody);

  res.status(200).send("OK");
});

const getTransactionHistory = asyncControllerWrapper(async (req, res) => {
  const advertiser_id = req.user.currentUser._id;
  const { pageNo, limitNo } = req.query;

  const result = await paymentService.getTransactionHistory({
    advertiser_id,
    pageNo: parseInt(pageNo),
    limitNo: parseInt(limitNo),
  });

  res.status(200).json({
    status_code: 200,
    message: "Transaction history retrieved successfully",
    data: result,
  });
});

module.exports = {
  initializePayment,
  verifyPayment,
  handleWebhook,
  getTransactionHistory,
};