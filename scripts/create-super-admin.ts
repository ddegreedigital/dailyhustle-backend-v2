#!/usr/bin/env node
/**
 * Create the first Super Admin (or promote an existing staff account).
 *   DATABASE_URL=... node scripts/create-super-admin.js you@company.com "First" "Last"
 * No password is set or shown: the person uses "Set or reset password" on
 * the admin login page and gets an email code.
 */
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const run = require("./_db");

const [email, first = "Super", last = "Admin"] = process.argv.slice(2);
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('Usage: node scripts/create-super-admin.js you@company.com "First" "Last"');
  process.exit(2);
}

run(async () => {
  const { adminModel } = require("../src/models");
  const e = email.trim().toLowerCase();
  const existing = await adminModel.findOne({ email: e });
  if (existing) {
    await adminModel.updateOne({ _id: existing._id }, { $set: { role: "Super Admin", status: true, is_archived: false } });
    console.log(`${e} is now an active Super Admin.`);
  } else {
    const password = bcrypt.hashSync(crypto.randomBytes(24).toString("hex"), 10);
    await adminModel.create({ email: e, first_name: first, last_name: last, role: "Super Admin", status: true, password });
    console.log(`Created Super Admin ${e}.`);
  }
  console.log('Next: open the admin login, choose "Set or reset password", and enter this email.');
});
