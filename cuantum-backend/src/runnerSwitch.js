// src/runnerSwitch.js
import express from 'express';
import { setRunnerPaused, isRunnerPaused as isRunnerPausedGlobal } from './runner.js';

export const runnerRouter = express.Router();

runnerRouter.get('/status', (_req, res) => {
  res.json({ paused: isRunnerPausedGlobal() });
});

runnerRouter.post('/pause', (_req, res) => {
  setRunnerPaused(true);
  res.json({ ok: true, paused: true });
});

runnerRouter.post('/resume', (_req, res) => {
  setRunnerPaused(false);
  res.json({ ok: true, paused: false });
});

export default runnerRouter;
