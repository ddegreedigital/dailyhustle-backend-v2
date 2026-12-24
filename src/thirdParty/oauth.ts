import axios from "axios";
import { OAuth2Client } from "google-auth-library";

const logger = require("../logger");
const { verifyToken: verifyFirebaseToken } = require("./firebase");

export type OAuthProvider = "google" | "facebook";

export interface VerifiedOAuthUser {
  uid: string;
  email: string;
  name: string;
  picture: string | null;
  provider: OAuthProvider;
}

export interface VerifyOAuthResult {
  success: boolean;
  data?: VerifiedOAuthUser;
  error?: string;
}

function getGoogleClientIds(): string[] {
  return String(process.env.GOOGLE_CLIENT_ID || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

function isEmailVerified(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  return value === true || value === "true";
}

function normalizeProvider(provider: unknown): OAuthProvider | null {
  const value = String(provider || "").toLowerCase();
  if (value === "google" || value === "google.com") return "google";
  if (value === "facebook" || value === "facebook.com") return "facebook";
  return null;
}

export async function verifyGoogleToken(token: string): Promise<VerifyOAuthResult> {
  const clientIds = getGoogleClientIds();
  if (clientIds.length === 0) {
    return { success: false, error: "Google login is not configured" };
  }

  const trimmed = String(token || "").trim();
  if (!trimmed) {
    return { success: false, error: "Google token is required" };
  }

  try {
    // Support both Google ID tokens (JWT with 3 dot-separated parts)
    // and Google OAuth2 access tokens from Google Identity Services token client.
    if (trimmed.split(".").length === 3) {
      const client = new OAuth2Client();
      const ticket = await client.verifyIdToken({
        idToken: trimmed,
        audience: clientIds,
      });
      const payload = ticket.getPayload();
      if (!payload || !payload.email) {
        return { success: false, error: "Email is required from Google" };
      }
      if (!isEmailVerified(payload.email_verified)) {
        return { success: false, error: "Google email is not verified" };
      }
      return {
        success: true,
        data: {
          uid: payload.sub,
          email: payload.email,
          name: payload.name || "",
          picture: payload.picture || null,
          provider: "google",
        },
      };
    }

    // Access token path: verify audience/authorized party via tokeninfo, then fetch userinfo
    const tokenInfoRes = await axios.get("https://www.googleapis.com/oauth2/v3/tokeninfo", {
      params: { access_token: trimmed },
      timeout: 10000,
    });
    const tokenInfo = tokenInfoRes.data || {};
    const aud = String(tokenInfo.aud || "");
    const azp = String(tokenInfo.azp || "");
    const audienceOk = clientIds.includes(aud) || clientIds.includes(azp);
    if (!audienceOk) {
      return { success: false, error: "Invalid Google token audience" };
    }

    const userInfoRes = await axios.get("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${trimmed}` },
      timeout: 10000,
    });
    const profile = userInfoRes.data || {};
    if (!profile.email) {
      return { success: false, error: "Email is required from Google" };
    }
    if (!isEmailVerified(profile.email_verified)) {
      return { success: false, error: "Google email is not verified" };
    }

    return {
      success: true,
      data: {
        uid: String(profile.sub || tokenInfo.sub || ""),
        email: String(profile.email),
        name: String(profile.name || ""),
        picture: profile.picture || null,
        provider: "google",
      },
    };
  } catch (error: any) {
    logger.error("Google token verification failed:", error?.response?.data || error?.message || error);
    return { success: false, error: "Invalid Google token" };
  }
}

export async function verifyFacebookToken(token: string): Promise<VerifyOAuthResult> {
  const appId = String(process.env.FACEBOOK_APP_ID || "").trim();
  const appSecret = String(process.env.FACEBOOK_APP_SECRET || "").trim();
  if (!appId) {
    return { success: false, error: "Facebook login is not configured" };
  }

  const trimmed = String(token || "").trim();
  if (!trimmed) {
    return { success: false, error: "Facebook token is required" };
  }

  try {
    if (appSecret) {
      const debugRes = await axios.get("https://graph.facebook.com/debug_token", {
        params: {
          input_token: trimmed,
          access_token: `${appId}|${appSecret}`,
        },
        timeout: 10000,
      });
      const debugData = debugRes.data?.data;
      if (!debugData?.is_valid || String(debugData.app_id) !== appId) {
        return { success: false, error: "Invalid Facebook token" };
      }
    }

    const meRes = await axios.get("https://graph.facebook.com/me", {
      params: {
        fields: "id,name,email,picture.type(large)",
        access_token: trimmed,
      },
      timeout: 10000,
    });
    const profile = meRes.data || {};
    if (!profile.id) {
      return { success: false, error: "Invalid Facebook token" };
    }
    if (!profile.email) {
      return { success: false, error: "Email is required from Facebook" };
    }

    return {
      success: true,
      data: {
        uid: String(profile.id),
        email: String(profile.email),
        name: String(profile.name || ""),
        picture: profile.picture?.data?.url || null,
        provider: "facebook",
      },
    };
  } catch (error: any) {
    logger.error("Facebook token verification failed:", error?.response?.data || error?.message || error);
    return { success: false, error: "Invalid Facebook token" };
  }
}

export async function verifyOAuthToken(params: {
  provider?: string;
  token?: string;
  firebase_token?: string;
}): Promise<VerifyOAuthResult> {
  if (params.token) {
    const provider = normalizeProvider(params.provider);
    if (provider === "google") {
      return verifyGoogleToken(params.token);
    }
    if (provider === "facebook") {
      return verifyFacebookToken(params.token);
    }
    return { success: false, error: "Unsupported OAuth provider" };
  }

  if (params.firebase_token) {
    const result = await verifyFirebaseToken(params.firebase_token);
    if (!result?.success || !result.data) {
      return { success: false, error: result?.error || "Invalid Firebase token" };
    }
    const provider = normalizeProvider(result.data.provider);
    if (!provider) {
      return { success: false, error: "Unsupported OAuth provider" };
    }
    return {
      success: true,
      data: {
        uid: result.data.uid,
        email: result.data.email,
        name: result.data.name || "",
        picture: result.data.picture || null,
        provider,
      },
    };
  }

  return { success: false, error: "OAuth token is required" };
}

module.exports = {
  verifyGoogleToken,
  verifyFacebookToken,
  verifyOAuthToken,
};
