const mongoose = require("mongoose");

const logger = require("../../logger");

const db_url = process.env.DATABASE_URL;

// Create connection to mongoDb
const createDbConnection = () => {
  mongoose
    .connect(db_url, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    })
    .then(async () => {
      logger.info("Database connected");
      // Wallet, campaign and payout changes use transactions, which MongoDB
      // only allows on a replica set (Atlas always is). Warn loudly if not.
      try {
        const hello = await mongoose.connection.db.admin().command({ hello: 1 });
        if (!hello.setName && hello.msg !== "isdbgrid") {
          logger.error("MongoDB is not a replica set: payments, campaigns and withdrawals will fail. Use Atlas or start mongod with --replSet.");
        }
      } catch (e) {
        logger.error(e);
      }
    })
    .catch((err) => logger.error(err));
};

module.exports = createDbConnection;
