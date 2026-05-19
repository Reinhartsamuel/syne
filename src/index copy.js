// src/index.js
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';

import authRouter, { authRequired } from './auth.js';
import webhookRouter from './webhooks.js';
import exchangesRouter from './exchanges.js';
import followersRouter from './followers.js';
import strategiesRouter from './strategies.js';
import ordersRouter from './orders.js';
import { startRunner } from './runner.js';
import execRouter from './execWebhook.js';
import runnerRouter from './runnerSwitch.js';
import creditsRouter from './credits.js';
import pnlRouter from './pnl.js';
import { startAutoPnlHarvester } from './pnlAuto.js';
import depositsRouter from './routes/Deposits.js';





async function main() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });
  console.log('[db] Mongo connected');

  const app = express();

  // --- request logger (dev aid) ---
  app.use((req, _res, next) => {
    const auth = req.headers.authorization ? 'yes' : 'no';
    console.log(`[REQ] ${req.method} ${req.originalUrl} auth=${auth}`);
    next();
  });

  // --- strict CORS so Authorization header is allowed ---
  const ALLOW = [
    'http://localhost:3000',
    'http://localhost:3001',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:3001',
    'https://api.cuantum.io', // backend itself (ok)
    'https://cuantum-fe.vercel.app',
    'https://cuantum.io/'
    // add your production FE domain here if/when you have one:
    // 'https://app.cuantum.xyz'
  ];
  app.use(cors({
    origin(origin, cb) {
      if (!origin) return cb(null, true);              // curl / server-to-server
      if (ALLOW.includes(origin)) return cb(null, true);
      return cb(new Error('Not allowed by CORS'));
    },
    methods: ['GET','POST','PATCH','PUT','DELETE','OPTIONS'],
    allowedHeaders: ['Content-Type','Authorization'],
    credentials: false,
  }));
  app.options('*', cors());

  app.use(express.json({ type:'*/*' }));

  app.get('/api/health', (_req,res)=>res.json({ok:true}));

  // quick token check to verify FE is sending Authorization
  app.get('/api/me', authRequired, (req, res) => {
    res.json({ ok: true, user: req.user });
  });

  // routers
  app.use('/api/auth', authRouter);
  app.use('/api/webhooks', webhookRouter);
  app.use('/api/exchanges', exchangesRouter);
  app.use('/api/followers', followersRouter);
  app.use('/api/strategies', strategiesRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/exec', execRouter);
    app.use('/api/runner', runnerRouter);
      app.use('/api/credits', creditsRouter);
  app.use('/api/pnl', pnlRouter);
  app.use('/api', depositsRouter);



  


  // dashboard sample (kept as-is, but use either id or _id defensively)
  app.get('/api/dashboard', authRequired, async (req,res)=>{
    const { Follower, Strategy, Order } = await import('./models.js');
    const uid = req.user._id || req.user.id;
    const followers = await Follower.find({ user: uid }).populate('strategy').lean();
    const strategies = await Strategy.find({ owner: uid }).lean();
    const followerIds = followers.map(f=>f._id);
    const recentOrders = await Order.find({ follower: { $in: followerIds } })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();
    res.json({ followers, strategies, recentOrders });
  });

  // unified 404 so you know when a path didn’t match any router
  app.use((req, res) => {
    console.warn(`[404] ${req.method} ${req.originalUrl}`);
    res.status(404).json({ error: 'Route not found', path: req.originalUrl });
  });

  const PORT = process.env.PORT || 3000;
  
  // Simple public runner control (no auth)
let runnerPaused = false;

app.get('/api/runner/status', (_req, res) => {
  res.json({ paused: runnerPaused });
});

app.post('/api/runner/pause', (_req, res) => {
  runnerPaused = true;
  res.json({ ok: true, paused: true });
});

app.post('/api/runner/resume', (_req, res) => {
  runnerPaused = false;
  res.json({ ok: true, paused: false });
});



  app.listen(PORT, ()=>console.log(`Server :${PORT}`));
  startAutoPnlHarvester();


  if ((process.env.RUN_RUNNER||'true').toLowerCase()==='true') startRunner();
}

main().catch((e)=>{ console.error(e); process.exit(1); });
export function isRunnerPaused() {
  return runnerPaused;
}