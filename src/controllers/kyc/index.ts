const { userModel, advertiserModel } = require("../../models");
const { uploadManyToCloudinary } = require("../../thirdParty/cloudinary");
const { AppError } = require("../../middleware/error");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const { sendResponse } = require("../../utils/helpers");

const kycController = {
  submit: asyncControllerWrapper(async (req, res) => {
    const currentUser = req.user && req.user.currentUser;
    if (!currentUser || !currentUser._id) {
      throw new AppError(401, "Please login.");
    }

    const typeKey = String(currentUser.type || "").toLowerCase();
    const Model =
      typeKey === "user"
        ? userModel
        : typeKey === "advertiser"
          ? advertiserModel
          : null;

    if (!Model) {
      throw new AppError(
        403,
        "KYC submission is only available for workers and advertisers."
      );
    }

    const fullName = String(req.body?.fullName || "").trim();
    const dobRaw = req.body?.dob;
    const address = String(req.body?.address || "").trim();
    const idCard = req.files?.idCard?.[0];
    const utilityBill = req.files?.utilityBill?.[0];

    if (!fullName) {
      throw new AppError(400, "Full name is required.");
    }
    if (!dobRaw) {
      throw new AppError(400, "Date of birth is required.");
    }
    const dobDate = new Date(dobRaw);
    if (Number.isNaN(dobDate.getTime())) {
      throw new AppError(400, "Invalid date of birth.");
    }
    if (!address) {
      throw new AppError(400, "Residential address is required.");
    }
    if (!idCard) {
      throw new AppError(400, "ID card document is required.");
    }

    if (
      !process.env.CLOUDINARY_CLOUD_NAME ||
      !process.env.CLOUDINARY_API_KEY ||
      !process.env.CLOUDINARY_API_SECRET
    ) {
      throw new AppError(503, "File upload storage is not configured.");
    }

    const existing = await Model.findById(currentUser._id).select("kyc");
    if (existing?.kyc?.is_approved && existing?.kyc?.status === "approved") {
      throw new AppError(400, "Your identity is already verified.");
    }

    const filesToUpload = utilityBill ? [idCard, utilityBill] : [idCard];
    const uploaded = await uploadManyToCloudinary(filesToUpload, "kyc");

    const idUpload = uploaded?.[0];
    if (!idUpload || !idUpload.src) {
      throw new AppError(502, "Failed to upload KYC ID document.");
    }

    const utilityUpload = utilityBill ? uploaded?.[1] : null;
    if (utilityBill && (!utilityUpload || !utilityUpload.src)) {
      throw new AppError(502, "Failed to upload utility bill document.");
    }

    const setFields = {
      "kyc.full_name": fullName,
      "kyc.DOB": dobDate,
      "kyc.residential_address": address,
      "kyc.id_src": idUpload.src,
      "kyc.is_approved": false,
      "kyc.status": "submitted",
    };

    if (utilityUpload?.src) {
      setFields["kyc.utility_bill_src"] = utilityUpload.src;
    }

    const updated = await Model.findByIdAndUpdate(
      currentUser._id,
      {
        $set: setFields,
        $unset: { "kyc.rejection_reason": "" },
      },
      { new: true }
    );

    if (!updated) {
      throw new AppError(404, "Account not found.");
    }

    return sendResponse(200, "KYC submitted successfully.", {
      kyc: updated.kyc,
    })(req, res);
  }),
};

module.exports = kycController;
