const bcrypt = require("bcrypt");

const {
  exampleModel,
  adminModel,
  userModel,
  notificationModel,
  trailModel,
  referralModel,
  taskModel,
  advertiserModel,
} = require("../../models/index");

const helpers = {
  async createExample() {
    const user = await helpers.createUser();

    let example = new exampleModel({
      title: "example title",
      description: "example description",
      user_id: user._id,
    });

    example = await example.save();

    return example;
  },

  async createAdmin() {
    let user = new adminModel({
      first_name: "Super",
      last_name: "Admin",
      email: `admin${Date.now()}@yopmail.com`,
      password: bcrypt.hashSync("password", 8),
      role: "Super Admin",
    });

    user = await user.save();

    return user;
  },

  async createUser() {
    let user = new userModel({
      first_name: "John",
      last_name: "Doe",
      email: `user${Date.now()}@yopmail.com`,
      password: bcrypt.hashSync("password", 8),
    });

    user = await user.save();

    return user;
  },

  async createNotification() {
    const user = await helpers.createUser();

    let notification = new notificationModel({
      user_id: user._id,
      title: "Example title",
      description: "Example description",
    });

    notification = await notification.save();

    return notification;
  },

  async createTrail() {
    const admin = await helpers.createAdmin();

    let trail = new trailModel({
      resource: "example",
      admin_id: admin._id,
      action: "Added example to list.",
    });

    trail = await trail.save();

    return trail;
  },

  async createReferral() {
    const referrer = await helpers.createUser();
    const referred = await helpers.createUser();

    let referral = new referralModel({
      referrer: referrer._id,
      referred: {
        friend: referred._id,
        earnings: { amount: 0, currency: "NGN" }
      },
      hustle_points: {
        earned: 0,
        is_rewarded: false
      }
    });

    referral = await referral.save();
    return { referral, referrer, referred };
  },

  async createTask() {
    const advertiser = await helpers.createAdvertiser();

    let task = new taskModel({
      title: "Test Task",
      advertiser_id: advertiser._id,
      description: "Test description",
      category: "Social Media",
      sub_category: "Instagram",
      instructions: "Follow account",
      country: "Nigeria",
      reward: { amount: 1000, amount_per_worker: 100, currency: "NGN" },
      slots: { max: 10, used: 0 },
      is_screenshot_required: true,
      approval: { num_days: 3, mode: "Platform" }
    });

    task = await task.save();
    return task;
  },

  async createAdvertiser() {
    let advertiser = new advertiserModel({
      first_name: "Test",
      last_name: "Advertiser",
      email: `advertiser${Date.now()}@yopmail.com`,
      password: bcrypt.hashSync("password", 8),
    });

    advertiser = await advertiser.save();
    return advertiser;
  },
};

module.exports = helpers;
