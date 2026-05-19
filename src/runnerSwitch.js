// src/runnerSwitch.js
import express from 'express';

let paused = false;

export function isRunnerPaused() {
  return paused;
}

export const runnerRouter = express.Router();

// No auth — public endpoints (lock down later with a secret if you want)
runnerRouter.get('/status', (_req, res) => {
  res.json({ paused });
});

runnerRouter.post('/pause', (_req, res) => {
  paused = true;
  res.json({ ok: true, paused });
});

runnerRouter.post('/resume', (_req, res) => {
  paused = false;
  res.json({ ok: true, paused });
});

export default runnerRouter;
