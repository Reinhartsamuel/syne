import express from 'express';
import { Strategy, Signal } from './models.js';
import { fanOutOrders } from './orderRouter.js';

const router = express.Router();

router.post('/tv', async (req,res)=>{
  try{
    const body = typeof req.body==='object' ? req.body : JSON.parse(req.body);
    const strategy = await Strategy.findOne({ secret: body.secret }).lean();
    if (!strategy) return res.status(401).json({ ok:false, error:'Invalid secret' });

    const sig = await Signal.create({ strategy: strategy._id, payload: { ...body, strategyId: String(strategy._id) } });
    const results = await fanOutOrders(String(sig._id), { ...body, strategyId: String(strategy._id), tag:'entry' });
    res.json({ ok:true, signalId: sig._id, results });
  }catch(e){ res.status(500).json({ ok:false, error: e.message }); }
});

export default router;
