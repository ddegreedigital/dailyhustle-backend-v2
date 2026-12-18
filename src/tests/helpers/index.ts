const {
  createExample,
  createAdmin,
  createUser,
  createNotification,
  createTrail,
  createReferral,
  createTask,
  createAdvertiser,
} = require("./createData");

const { connectDB, disconnectDB } = require("./dbConfig");

module.exports = {
  createExample,
  createAdmin,
  createUser,
  createNotification,
  createTrail,
  createReferral,
  createTask,
  createAdvertiser,
  connectDB,
  disconnectDB,
};
