import express from 'express';
import { UserCredit } from '../models.js';
import { requireAuth } from '../middleware/auth.js';

const router = express.Router();

/**
 * GET /api/credits
 * returns current user's credit balance
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    let credit = await UserCredit.findOne({ user: req.user._id });

    // Auto-create if missing
    if (!credit) {
      credit = await UserCredit.create({
        user: req.user._id,
        balance: 0
      });
    }

    res.json({
      balance: credit.balance
    });
  } catch (e) {
    console.error('GET /credits error:', e);
    res.status(500).json({ error: 'Failed to load credits' });
  }
});

/**
 * POST /api/credits/add
 * admin/manual add credit
 */
router.post('/add', requireAuth, async (req, res) => {
  try {
    const { amount } = req.body;
    if (typeof amount !== 'number')
      return res.status(400).json({ error: 'Invalid amount' });

    const credit = await UserCredit.findOneAndUpdate(
      { user: req.user._id },
      { $inc: { balance: amount } },
      { upsert: true, new: true }
    );

    res.json({ balance: credit.balance });
  } catch (e) {
    console.error('POST /credits/add error:', e);
    res.status(500).json({ error: 'Failed to add credits' });
  }
});

export default router;
