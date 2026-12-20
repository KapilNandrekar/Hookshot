const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const authMiddleware = require('../middleware/authMiddleware'); 
const { createLimiter } = require('../rateLimiter');
const { sendVerificationEmail } = require('../utils/mailer');
const { CODE_TTL_MS, generateVerificationCode, hashCode } = require('../utils/verification');
const loginLimiter = createLimiter({ limit: 5, windowMs: 60 * 1000 });
const loginRateLimit = loginLimiter.middleware(
  (req) => `${req.ip}:${req.body.email}`
);

// Step 5: limit guessing of codes and spamming of resend requests (same limiter as login)
const verifyLimiter = createLimiter({ limit: 5, windowMs: 60 * 1000 });
const verifyRateLimit = verifyLimiter.middleware((req) => `${req.ip}:${req.body?.email}`);
const resendLimiter = createLimiter({ limit: 3, windowMs: 60 * 1000 });
const resendRateLimit = resendLimiter.middleware((req) => `${req.ip}:${req.body?.email}`);

const router = express.Router();

router.post('/signup', async (req, res) => {
  try {
    const { email, password } = req.body;

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists with this email.' });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // Step 5: create a 6-digit code. Only its hash and an expiry time are stored.
    const code = generateVerificationCode();

    const newUser = new User({
      email,
      passwordHash,
      emailVerificationCodeHash: hashCode(code),
      emailVerificationExpires: new Date(Date.now() + CODE_TTL_MS),
    });
    await newUser.save();

    // Step 5: send the email. This never throws; a failure only makes emailSent false.
    const { ok: emailSent } = await sendVerificationEmail(newUser.email, code);

    res.status(201).json({ message: 'User created successfully.', emailSent });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error during signup.' });
  }
});

router.post('/verify-email', verifyRateLimit, async (req, res) => {
  try {
    const { email, code } = req.body;

    // Only plain strings or numbers are accepted (blocks tricks like { "$ne": null } as the email)
    if (typeof email !== 'string' || !['string', 'number'].includes(typeof code)) {
      return res.status(400).json({ error: 'Email and code are required.' });
    }

    const user = await User.findOne({ email });

    // One generic answer for every failure, so nothing reveals whether the email exists
    const valid =
      user &&
      user.emailVerificationCodeHash &&
      user.emailVerificationExpires > new Date() &&
      user.emailVerificationCodeHash === hashCode(String(code).trim());

    if (!valid) {
      return res.status(400).json({ error: 'Invalid or expired verification code.' });
    }

    user.emailVerified = true;
    user.emailVerificationCodeHash = undefined;   // single use: the code can't be reused
    user.emailVerificationExpires = undefined;
    await user.save();

    res.json({ message: 'Email verified successfully.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error during verification.' });
  }
});

// Extra (not in the PDF): lets a user ask for a new code if the first email never arrived
router.post('/resend-verification', resendRateLimit, async (req, res) => {
  try {
    const { email } = req.body;
    if (typeof email !== 'string' || !email) {
      return res.status(400).json({ error: 'Email is required.' });
    }

    const user = await User.findOne({ email });
    if (user && !user.emailVerified) {
      const code = generateVerificationCode();
      user.emailVerificationCodeHash = hashCode(code);
      user.emailVerificationExpires = new Date(Date.now() + CODE_TTL_MS);
      await user.save();
      await sendVerificationEmail(user.email, code);
    }

    // The same answer whether or not the account exists
    res.json({ message: 'If the account exists and is not verified, a new code has been sent.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error while resending the code.' });
  }
});

router.post('/login',  loginRateLimit , async (req, res) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(400).json({ error: 'Invalid email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(400).json({ error: 'Invalid email or password.' });
    }

    const payload = {
      id: user._id
    };

    const accessToken = jwt.sign(
      payload, 
      process.env.JWT_SECRET, 
      { expiresIn: '15m' }
    );

    const refreshPayload = { id: user._id, version: user.refreshTokenVersion };
    const refreshToken = jwt.sign(refreshPayload, process.env.JWT_REFRESH_SECRET, { expiresIn: '7d' });
    res.cookie('refreshToken', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production', 
      sameSite: 'Strict',
      maxAge: 7 * 24 * 60 * 60 * 1000 
    });

    res.json({ token: accessToken, message: 'Login successful.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error during login.' });
  }
});

router.post('/refresh', async (req, res) => {
  try {
    const refreshToken = req.cookies.refreshToken;
    if (!refreshToken) return res.status(401).json({ error: 'No refresh token.' });

    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    const user = await User.findById(decoded.id);
    
    if (!user || user.refreshTokenVersion !== decoded.version) {
      return res.status(401).json({ error: 'Token revoked. Log in again.' });
    }

    const newAccessToken = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '15m' });
    res.json({ token: newAccessToken });
  } catch (error) {
    res.status(401).json({ error: 'Invalid refresh token.' });
  }
});

router.post('/logout', authMiddleware, async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.user.id, { $inc: { refreshTokenVersion: 1 } });
    
    res.clearCookie('refreshToken');
    res.json({ message: 'Logged out successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Server error during logout.' });
  }
});

module.exports = router;