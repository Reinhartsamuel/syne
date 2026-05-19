// runnerControl.js
import fetch from 'node-fetch';

const API_BASE = process.env.API_BASE || 'http://localhost:3000';

async function callRunner(path, method = 'GET') {
  const res = await fetch(`${API_BASE}/api/runner${path}`, { method });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

(async () => {
  const cmd = process.argv[2]; // "status" | "pause" | "resume"
  try {
    if (cmd === 'status') {
      console.log(await callRunner('/status'));
    } else if (cmd === 'pause') {
      console.log(await callRunner('/pause', 'POST'));
    } else if (cmd === 'resume') {
      console.log(await callRunner('/resume', 'POST'));
    } else {
      console.log('Usage: node runnerControl.js <status|pause|resume>');
    }
  } catch (err) {
    console.error('Error:', err.message);
  }
})();
