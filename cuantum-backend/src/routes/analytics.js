import express from 'express';
import {
  getFollowerPerformance,
} from '../analytics/followerAnalytics.js';
import {
  getStrategyPerformance,
} from '../analytics/strategyAnalytics.js';

const router = express.Router();

router.get('/follower/:id', async (req, res) => {
  const data = await getFollowerPerformance(req.params.id);
  res.json(data);
});

router.get('/strategy/:id', async (req, res) => {
  const data = await getStrategyPerformance(req.params.id);
  res.json(data);
});

export default router;
