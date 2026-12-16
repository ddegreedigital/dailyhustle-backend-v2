// Shared by the scripts: connect with DATABASE_URL, then run fn and close.
require("dotenv").config();
const mongoose = require("mongoose");

module.exports = async (fn) => {
  if (!process.env.DATABASE_URL) {
    console.error("Set DATABASE_URL first (the database you mean to change).");
    process.exit(2);
  }
  await mongoose.connect(process.env.DATABASE_URL);
  const host = mongoose.connection.host;
  const name = mongoose.connection.name;
  console.log(`Connected to ${name} on ${host}\n`);
  try {
    await fn(mongoose);
  } finally {
    await mongoose.disconnect();
  }
};
