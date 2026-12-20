const crypto = require('crypto');

// How long a code stays valid (10 minutes). Can be shortened with an env variable for testing.
const CODE_TTL_MS = Number(process.env.VERIFICATION_CODE_TTL_MS) || 10 * 60 * 1000;

// A random 6-digit code such as "042917" (cryptographically secure, never Math.random)
function generateVerificationCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

// Only the hash of the code is stored in MongoDB
function hashCode(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}

module.exports = { CODE_TTL_MS, generateVerificationCode, hashCode };