const b = require("../utils/businessAccounts");
const policy = require("../utils/policy");
const pricing = require("../utils/pricing");

const good = { business_name: "Nectar Foods", display_name: "Nectar Foods Sales", name_pattern: "nectarfoods.sales", recovery_email: "it@nectarfoods.ng", recovery_phone: "+234 803 000 0000", purpose: "Sales and orders", own_use: true };
const G = "Gmail business account";

describe("business accounts", () => {
  test("a complete brief is accepted and tidied", () => {
    const out = b.cleanBusiness({ ...good, recovery_email: " IT@NectarFoods.ng " }, G);
    expect(out).toMatchObject({ template: "business", provider: "Gmail", recovery_email: "it@nectarfoods.ng", own_use: true });
  });
  test("it is priced, and the profile set-up adds to the floor", () => {
    expect(pricing.minimumPrice(b.CATEGORY, G)).toBe(250);
    expect(b.floorFor(250, { profile: true })).toBe(350);
  });
  test.each([
    [{ own_use: false }, /own use/],
    [{ recovery_email: "nope" }, /recovery email/],
    [{ recovery_phone: "12" }, /recovery phone/],
    [{ display_name: "Chidi Okafor" }, /business name/],
    [{ name_pattern: "a" }, /start of the new addresses/],
    [{ purpose: "Other", purpose_note: "To post reviews on our Google page" }, /can't be used to post reviews/],
  ])("refuses %j", (patch, msg) => {
    expect(() => b.cleanBusiness({ ...good, ...patch }, G)).toThrow(msg);
  });
  test("a note left from another purpose is dropped, not checked", () => {
    const out = b.cleanBusiness({ ...good, purpose_note: "old note about reviews" }, G);
    expect(out.purpose_note).toBe("");
  });
  test("an unknown provider is refused", () => expect(() => b.cleanBusiness(good, "Instagram")).toThrow(/provider/));
  test("campaign text about reviews or votes is refused", () => {
    expect(b.engagementProblem("Accounts to leave 5 star reviews")).toMatch(/own use/);
    expect(b.engagementProblem("Inboxes for our sales team")).toBeNull();
  });
  test("proof: right provider, right start, never a password, used once", () => {
    const c = b.cleanBusiness(good, G);
    expect(b.proofProblem(G, c, { address: "nectarfoods.sales01@gmail.com" })).toBeNull();
    expect(b.proofProblem(G, c, { address: "nectarfoods.sales01@yahoo.com" })).toMatch(/Gmail/);
    expect(b.proofProblem(G, c, { address: "someone@gmail.com" })).toMatch(/must start/);
    expect(b.proofProblem(G, c, { address: "nectarfoods.sales01@gmail.com", note: "password: Abc12345" })).toMatch(/Never send a password/);
    expect(b.proofProblem(G, c, { address: "nectarfoods.sales01@gmail.com" }, true)).toMatch(/already sent/);
  });
  test("proof fields ask for no password; the profile adds a screenshot", () => {
    const f = b.proofFor(G, { ...good, profile: true });
    expect(f.map((x) => x.key)).toEqual(["address", "screenshot", "profile_shot", "signed_out", "no_password"]);
    expect(f.some((x) => /password/i.test(x.key) && x.type === "text")).toBe(false);
  });
  test("the fixed steps pass the campaign policy and carry the business's details", () => {
    const text = b.instructionsFor(G, b.cleanBusiness(good, G));
    expect(text).toContain("Nectar Foods Sales");
    expect(text).toContain("never asked for");
    expect(policy.check({ instructions: text }).ok).toBe(true);
  });
  test("the description the employer form sends passes the campaign policy", () => {
    const d = "<p>Set up a Gmail email account that belongs to Nectar Foods, for the business's own use (sales and orders). The business's recovery email and phone go on the account, and the business takes it over with them. The password is never asked for.</p>";
    expect(policy.check({ title: "Gmail account for Nectar Foods", description: d }).ok).toBe(true);
    expect(b.engagementProblem(d)).toBeNull();
  });
  test("workers browsing don't see the recovery details", () => {
    const v = b.forBrowsing(b.cleanBusiness(good, G));
    expect(v.recovery_email).toBeUndefined();
    expect(v.recovery_phone).toBeUndefined();
    expect(v.recovery_hidden).toBe(true);
  });
});

describe("business accounts bundle", () => {
  const bundles = require("../services/bundles");
  test("can't be mixed with a review or any other task", async () => {
    const items = [
      { category: "Business Accounts", sub_category: "Gmail business account", reward: { amount_per_worker: 250 }, slots: { max: 2 }, business: good },
      { category: "Review", sub_category: "Google Review", review_type: "Open", reward: { amount_per_worker: 100 }, slots: { max: 2 } },
    ];
    await expect(bundles.launch({ advertiser_id: "a", items }, {}, {}, {})).rejects.toThrow(/bundle of their own/);
  });
});

describe("bundle saving", () => {
  test("bundles pay a lower platform fee; worker pay is unchanged", () => {
    expect(pricing.bundleFeeRate(1)).toBe(0.15);
    expect(pricing.bundleFeeRate(2)).toBe(0.12);
    expect(pricing.bundleFeeRate(5)).toBe(0.1);
    const normal = pricing.quote({ category: "Instagram", subCategory: "Follow", perWorker: 100, workers: 50 });
    const bundled = pricing.quote({ category: "Instagram", subCategory: "Follow", perWorker: 100, workers: 50, feeRate: pricing.bundleFeeRate(2) });
    expect(bundled.rewards).toBe(normal.rewards);
    expect(bundled.total).toBeLessThan(normal.total);
    expect(bundled).toMatchObject({ fee: 600, fee_rate: 0.12, vat: 45, total: 5645 });
  });
  test("a fee above the normal rate is never used", () => {
    expect(pricing.quote({ category: "Instagram", subCategory: "Follow", perWorker: 100, workers: 50, feeRate: 0.5 }).fee_rate).toBe(0.15);
  });
  test("refunds and top-ups use the rate the campaign was charged", () => {
    const t = { reward: { fee_rate: 0.12 } };
    expect(pricing.feeRateOf(t)).toBe(0.12);
    expect(pricing.feeRateOf({ reward: {} })).toBe(0.15);
    expect(pricing.extraSlotsCost(100, 10, 7.5, pricing.feeRateOf(t))).toBe(1129);
    expect(pricing.extraSlotsCost(100, 10, 7.5)).toBe(1161.25);
  });
});
