// routes/wallet.depositAddress.js
import express from 'express';
import { UserDepositAddress } from '../models.js';
import { authRequired } from '../auth.js';
import { deriveEvmAddress } from '../lib/deriveAddress.js';

const router = express.Router();

router.get('/deposit-address', authRequired, async (req, res) => {
  const { network } = req.query;
  if (!['BEP20'].includes(network))
    return res.status(400).json({ error: 'Unsupported network' });

  // already exists?
  let addr = await UserDepositAddress.findOne({
    user: req.user.id,
    network,
  })
  .select('-privateKey')
  .lean();

  if (!addr) {
    // derive new address
    const last = await UserDepositAddress
      .findOne()
      .sort({ derivationIndex: -1 })
      .lean();

    const index = last ? last.derivationIndex + 1 : 0;
    const { address, privateKey } = deriveEvmAddress(index);

    const doc = await UserDepositAddress.create({
      user: req.user.id,
      network,
      address: address.toLowerCase(),
      privateKey,
      derivationIndex: index,
    });

    // Security: Ensure privateKey is never exposed to frontend/logs
    addr = doc.toObject();
    delete addr.privateKey;
  }

  res.json({
    network,
    address: addr.address,
    memo: null,
  });
});

export default router;
