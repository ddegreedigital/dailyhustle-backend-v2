const mockVerifyOAuthToken = jest.fn();
const mockStoreSession = jest.fn().mockResolvedValue(undefined);
const mockNotify = jest.fn();
const mockGetToken = jest.fn((..._args: any[]) => "mock-jwt-token");

const mockUserModel = {
  findByIdAndUpdate: jest.fn().mockResolvedValue({}),
  create: jest.fn(),
};
const mockUserExistFn = jest.fn();

jest.mock("../thirdParty/oauth", () => ({
  verifyOAuthToken: (...args: any[]) => mockVerifyOAuthToken(...args),
}));

jest.mock("../models/db/redis", () => ({
  storeSession: (...args: any[]) => mockStoreSession(...args),
}));

jest.mock("../services/notifications", () => ({
  notify: (...args: any[]) => mockNotify(...args),
  notifyOrThrow: jest.fn(),
}));

jest.mock("../utils/auths", () => ({
  getToken: (...args: any[]) => mockGetToken(...args),
}));

jest.mock("../middleware/appMap", () => ({
  user: {
    Model: mockUserModel,
    userExistFn: (...args: any[]) => mockUserExistFn(...args),
  },
  advertiser: {
    Model: mockUserModel,
    userExistFn: (...args: any[]) => mockUserExistFn(...args),
  },
}));

const validation = require("../services/validation/auth");
const authService = require("../services/auths");

describe("Direct OAuth validation and login", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("validation accepts direct Google, Facebook, and legacy Firebase payloads", () => {
    expect(
      validation.oauthLogin({ provider: "google", token: "goog-tok", app: "user" }).error,
    ).toBeUndefined();
    expect(
      validation.oauthLogin({ provider: "facebook", token: "fb-tok", app: "advertiser" }).error,
    ).toBeUndefined();
    expect(
      validation.oauthLogin({ firebase_token: "legacy-fb-tok", app: "user" }).error,
    ).toBeUndefined();
  });

  test("validation rejects missing token or missing provider when token is supplied", () => {
    expect(validation.oauthLogin({ app: "user" }).error).toBeDefined();
    expect(validation.oauthLogin({ token: "goog-tok", app: "user" }).error).toBeDefined();
    expect(
      validation.oauthLogin({ provider: "apple", token: "tok", app: "user" }).error,
    ).toBeDefined();
  });

  test("logs in an existing Google user matched by email and preserves account", async () => {
    const existing = {
      _id: "u1",
      email: "alice@example.com",
      auth_provider: "google",
      google_id: "",
      account_status: "ACTIVE",
    };
    mockVerifyOAuthToken.mockResolvedValue({
      success: true,
      data: {
        uid: "google-sub-123",
        email: "alice@example.com",
        name: "Alice Example",
        picture: "https://example.com/a.png",
        provider: "google",
      },
    });
    mockUserExistFn.mockResolvedValue(existing);

    const res = await authService.oauthLogin({
      provider: "google",
      token: "goog-tok",
      app: "user",
    });

    expect(res).toEqual({
      token: "mock-jwt-token",
      isNewUser: false,
      requires_onboarding: false,
    });
    expect(mockUserModel.findByIdAndUpdate).toHaveBeenCalledWith("u1", {
      google_id: "google-sub-123",
    });
    expect(mockStoreSession).toHaveBeenCalledWith(existing, "mock-jwt-token");
  });

  test("logs in an existing Facebook user matched by email", async () => {
    const existing = {
      _id: "u2",
      email: "bob@example.com",
      auth_provider: "facebook",
      facebook_id: "fb-existing",
      account_status: "ACTIVE",
    };
    mockVerifyOAuthToken.mockResolvedValue({
      success: true,
      data: {
        uid: "fb-existing",
        email: "bob@example.com",
        name: "Bob Example",
        picture: null,
        provider: "facebook",
      },
    });
    mockUserExistFn.mockResolvedValue(existing);

    const res = await authService.oauthLogin({
      provider: "facebook",
      token: "fb-tok",
      app: "user",
    });

    expect(res).toEqual({
      token: "mock-jwt-token",
      isNewUser: false,
      requires_onboarding: false,
    });
    expect(mockUserModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  test("rejects email-password account attempting Google login", async () => {
    mockVerifyOAuthToken.mockResolvedValue({
      success: true,
      data: {
        uid: "g-1",
        email: "pw@example.com",
        name: "Pw User",
        picture: null,
        provider: "google",
      },
    });
    mockUserExistFn.mockResolvedValue({
      _id: "u3",
      email: "pw@example.com",
      auth_provider: "email",
      account_status: "ACTIVE",
    });

    await expect(
      authService.oauthLogin({ provider: "google", token: "goog-tok", app: "user" }),
    ).rejects.toThrow("password");
  });

  test("rejects Facebook account attempting Google login", async () => {
    mockVerifyOAuthToken.mockResolvedValue({
      success: true,
      data: {
        uid: "g-2",
        email: "fb@example.com",
        name: "Fb User",
        picture: null,
        provider: "google",
      },
    });
    mockUserExistFn.mockResolvedValue({
      _id: "u4",
      email: "fb@example.com",
      auth_provider: "facebook",
      account_status: "ACTIVE",
    });

    await expect(
      authService.oauthLogin({ provider: "google", token: "goog-tok", app: "user" }),
    ).rejects.toThrow("Facebook");
  });

  test("creates a new INCOMPLETE user when email does not exist", async () => {
    mockVerifyOAuthToken.mockResolvedValue({
      success: true,
      data: {
        uid: "g-new",
        email: "NewUser@Example.com",
        name: "New Person",
        picture: "https://example.com/p.png",
        provider: "google",
      },
    });
    mockUserExistFn.mockResolvedValue(null);
    mockUserModel.create.mockResolvedValue({
      _id: "u-new",
      first_name: "New",
      email: "newuser@example.com",
      auth_provider: "google",
      account_status: "INCOMPLETE",
    });

    const res = await authService.oauthLogin({
      provider: "google",
      token: "goog-tok",
      app: "user",
    });

    expect(mockUserModel.create).toHaveBeenCalledWith({
      first_name: "New",
      last_name: "Person",
      email: "newuser@example.com",
      auth_provider: "google",
      photo: "https://example.com/p.png",
      status: true,
      account_status: "INCOMPLETE",
      google_id: "g-new",
    });
    expect(res).toEqual({
      token: "mock-jwt-token",
      isNewUser: true,
      requires_onboarding: true,
    });
    expect(mockNotify).toHaveBeenCalled();
  });
});
