const admin = require("firebase-admin");

const logger = require("../logger");

// Service-account credentials come from the environment, never from a file in
// the repository. Set ONE of:
//   FIREBASE_SERVICE_ACCOUNT_BASE64 - base64 of the service-account JSON
//   FIREBASE_SERVICE_ACCOUNT        - the raw service-account JSON
//   GOOGLE_APPLICATION_CREDENTIALS  - path to the JSON on the server (outside the repo)
function loadCredential() {
  const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;

  try {
    if (b64) {
      return admin.credential.cert(
        JSON.parse(Buffer.from(b64, "base64").toString("utf8")),
      );
    }
    if (raw) {
      return admin.credential.cert(JSON.parse(raw));
    }
    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      return admin.credential.applicationDefault();
    }
  } catch (error) {
    logger.error("Invalid Firebase service-account configuration:", error);
  }
  return null;
}

const credential = loadCredential();

if (credential && !admin.apps.length) {
  admin.initializeApp({ credential });
} else if (!credential) {
  logger.error(
    "Firebase is not configured: push notifications and social login are disabled.",
  );
}

const isFirebaseReady = () => admin.apps.length > 0;

function sendPush(title, description, device_id, metadata) {
  try {
    if (!title || typeof title != "string") {
      logger.info("Push notification title is required: ", title);
      return false;
    }

    if (!description || typeof description != "string") {
      logger.info("Push notification description is required: ", description);
      return false;
    }

    if (!isValidFCMToken(device_id)) {
      logger.info("Push notification device_token is invalid: ", device_id);
      return false;
    }

    if (!isFirebaseReady()) {
      logger.info("Push notification skipped: Firebase not configured");
      return false;
    }

    const message = {
      notification: {
        title: title,
        body: description,
      },
      token: device_id,
      data: metadata,
    };

    admin
      .messaging()
      .send(message)
      .then((response) => {
        logger.info("Push notification sent:", response);
      })
      .catch((error) => {
        logger.error("Error sending push notification:", error);
      });
  } catch (error) {
    logger.error("Error sending push notification:", error);
  }
}

function isValidFCMToken(token) {
  return typeof token === "string" && token.length > 100;
}

async function verifyToken(firebaseToken) {
  if (!isFirebaseReady()) {
    return { success: false, error: "Social login is not configured" };
  }
  try {
    const decodedToken = await admin.auth().verifyIdToken(firebaseToken);
    return {
      success: true,
      data: {
        uid: decodedToken.uid,
        email: decodedToken.email,
        name: decodedToken.name,
        picture: decodedToken.picture,
        provider: decodedToken.firebase.sign_in_provider,
      },
    };
  } catch (error) {
    logger.error("Firebase token verification failed:", error);
    return {
      success: false,
      error: error.message,
    };
  }
}

module.exports = {
  sendPush,
  admin,
  verifyToken,
};
