const adminModel = require("./admin");
const adminRoleModel = require("./adminRole");
const draftModel = require("./draft");
const userModel = require("./user");
const trailModel = require("./trail");
const notificationModel = require("./notification");
const validationModel = require("./validation");
const taskModel = require("./task");
const taskProofModel = require("./taskProof");
const referralModel = require("./referral");
const walletModel = require("./wallet");
const advertiserModel = require("./advertiser");
const exampleModel = require("./example");
const transactionModel = require("./transaction");
const referralCodeModel = require("./referralCode");
const notificationBroadcastModel = require("./notificationBroadcast");
const settingModel = require("./setting");
const bonusModel = require("./bonus");
const rollingJacketModel = require("./rollingJacket");
const membershipModel = require("./membership");
const workerListModel = require("./workerList");
const pushSubscriptionModel = require("./pushSubscription");
const screeningResultModel = require("./screeningResult");
const catalogEntryModel = require("./catalogEntry");
const legalDocumentModel = require("./legalDocument");
const messageLogModel = require("./messageLog");
const dataRequestModel = require("./dataRequest");
const { ProofImage: proofImageModel, Rating: ratingModel, WebhookEndpoint: webhookEndpointModel, WebhookDelivery: webhookDeliveryModel } = require("./phase8");
const { CreativeEntry: creativeEntryModel } = require("./creative");
const { UgcJob: ugcJobModel } = require("./ugc");
const { DataItem: dataItemModel, DataWorker: dataWorkerModel } = require("./dataWork");
const { Counter: counterModel, FundingRequest: fundingRequestModel, ApiKey: apiKeyModel } = require("./billing");
const conversationModel = require("./conversation");
const reconciliationModel = require("./reconciliation");
const platformRewardModel = require("./platformReward");
const platformFundingModel = require("./platformFunding");
const unmatchedDepositModel = require("./unmatchedDeposit");

module.exports = {
  creativeEntryModel,
  ugcJobModel,
  dataItemModel,
  dataWorkerModel,
  adminModel,
  draftModel,
  adminRoleModel,
  userModel,
  trailModel,
  notificationModel,
  validationModel,
  taskModel,
  taskProofModel,
  referralModel,
  walletModel,
  advertiserModel,
  exampleModel,
  transactionModel,
  referralCodeModel,
  notificationBroadcastModel,
  settingModel,
  bonusModel,
  rollingJacketModel,
  membershipModel,
  workerListModel,
  pushSubscriptionModel,
  screeningResultModel,
  catalogEntryModel,
  legalDocumentModel,
  messageLogModel,
  counterModel,
  fundingRequestModel,
  apiKeyModel,
  dataRequestModel,
  proofImageModel,
  ratingModel,
  webhookEndpointModel,
  webhookDeliveryModel,
  conversationModel,
  reconciliationModel,
  platformRewardModel,
  platformFundingModel,
  unmatchedDepositModel,
};
