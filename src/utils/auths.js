const { sign } = require("jsonwebtoken");

const auths = {
  getToken(user) {
    const secretKey = process.env.SECRET_KEY;
    if (!secretKey) {
      throw new Error("Server authentication is not configured.");
    }

    return sign(
      {
        currentUser: {
          _id: user._id,
          email: user.email,
          phone: user.phone,
          status: user.status,
          type: user.type,
          role: user.role,
        },
      },
      secretKey,
      { expiresIn: "30d" }
    );
  },
};

module.exports = auths;
