import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { User, UserCredit } from './models.js';
import { sendEmail } from './services/mail.js';

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';

export function authRequired(req, res, next) {
  let token = null;
  const auth = req.headers.authorization || '';
  const [type, authToken] = auth.split(' ');
  if (type === 'Bearer' && authToken) {
    token = authToken;
  } else if (req.query && req.query.token) {
    token = req.query.token;
  }
  if (!token) {
    return res.status(401).json({ error: 'Missing token' });
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const uid = payload.sub || payload._id || payload.id;
    if (!uid) return res.status(401).json({ error: 'Invalid token (no sub)' });

    req.user = {
      _id: uid,
      id: uid,
      email: payload.email,
      role: payload.role
    };
    return next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

export function tryAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  const [type, token] = auth.split(' ');
  if (type !== 'Bearer' || !token) {
    return next();
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const uid = payload.sub || payload._id || payload.id;
    if (uid) {
      req.user = { _id: uid, id: uid, email: payload.email };
    }
  } catch (e) {
    // ignore invalid token in optional auth
  }
  next();
}

const router = express.Router();

export function adminRequired(req, res, next) {
  try {
    if (!req.user || req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin only' });
    }
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
}

router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email required' });

    const user = await User.findOne({ email });
    if (!user) {
      // Don't reveal if user exists
      return res.json({ ok: true, message: 'If that email exists, we sent a reset link.' });
    }

    const token = crypto.randomBytes(20).toString('hex');
    user.resetPasswordToken = token;
    user.resetPasswordExpires = Date.now() + 3600000; // 1 hour
    await user.save();

    const resetUrl = `${req.headers.origin || 'http://localhost:3000'}/reset-password?token=${token}`;
    const html = `
      <p>You requested a password reset.</p>
      <p>Click this <a href="${resetUrl}">link</a> to reset your password.</p>
      <p>If you didn't request this, please ignore this email.</p>
    `;

    await sendEmail(user.email, 'Password Reset Request', html);
    res.json({ ok: true, message: 'If that email exists, we sent a reset link.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const { token, password } = req.body;
    if (!token || !password) return res.status(400).json({ error: 'Token and password required' });

    const user = await User.findOne({
      resetPasswordToken: token,
      resetPasswordExpires: { $gt: Date.now() },
    });

    if (!user) return res.status(400).json({ error: 'Password reset token is invalid or has expired.' });

    user.passwordHash = await bcrypt.hash(password, 10);
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    res.json({ ok: true, message: 'Password has been reset.' });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/register', async (req, res) => {
  try {
    const { email, password, referralCode } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'email and password required' });
    const exists = await User.findOne({ email });
    if (exists) return res.status(400).json({ error: 'email already registered' });

    // Referrer lookup
    let referrerId = null;
    if (referralCode) {
      const refUser = await User.findOne({ referralCode });
      if (refUser) referrerId = refUser._id;
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({ 
      email, 
      passwordHash, 
      role: 'user',
      // referralCode: generated only for Pro users later
      referrer: referrerId
    });

    const token = jwt.sign({ id: String(user._id), email: user.email, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, email: user.email } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const user = await User.findOne({ email });
    if (!user) return res.status(401).json({ error: 'invalid credentials' });
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'invalid credentials' });
    const token = jwt.sign({ id: String(user._id), email: user.email, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user._id, email: user.email } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/me', authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    delete user.passwordHash;
    user.id = user._id;
    res.json(user);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
