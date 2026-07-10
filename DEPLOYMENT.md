# Deployment Prompt — Cuantum on VPS

> **Target:** Self-contained prompt for an AI agent running on the VPS.
> **Stack:** Node.js (Express backend + Next.js 14 frontend), MongoDB, PM2, Nginx, Let's Encrypt.
> **Domain:** `https://cuantum.tuttilabs.xyz`
> **Assumption:** This entire repo has been SCP'd to `/home/admin/repos/cuantum/` (or adjust the path below). The VPS is already hardened with UFW. Node.js 20+ and npm are installed. MongoDB is installed and running (or use MongoDB Atlas — update MONGODB_URI accordingly).
>
> Execute every step in order. Stop and report any error before continuing.

---

## Step 1 — Confirm prerequisites

```bash
node -v         # expect >= 20
npm -v          # expect >= 10
which nginx     # should exist
which certbot   # should exist (install: sudo apt install certbot python3-certbot-nginx -y)
pm2 -v          # should exist (install: npm i -g pm2)
```

If MongoDB runs locally:
```bash
sudo systemctl status mongod   # should be active
```
If using MongoDB Atlas, skip and ensure `MONGODB_URI` points to your Atlas cluster.

---

## Step 2 — Create backend `.env`

```bash
cd /home/admin/repos/cuantum/cuantum-backend
```

Create `cuantum-backend/.env`:

```
MONGODB_URI=mongodb://127.0.0.1:27017/copier
PORT=3000
JWT_SECRET=<your-64-char-hex-secret>
TV_SECRET=<your-tradingview-webhook-secret>
RUN_RUNNER=true
# Optional — set only if you use a proxy for exchange API calls:
# EXCHANGE_PROXY_URL=
# Optional — BSC deposit mnemonic:
# DEPOSIT_MNEMONIC=
```

> **Important:** `PORT=3000` must stay as-is — nginx will proxy to it. Replace `<...>` placeholders with real values. If you're copying from a previous `.env`, make sure PORT is 3000.

---

## Step 3 — Install backend dependencies

```bash
cd /home/admin/repos/cuantum/cuantum-backend
npm install
```

---

## Step 4 — Create frontend `.env.local`

```bash
cd /home/admin/repos/cuantum/cuantum-frontend
```

Create `cuantum-frontend/.env.local`:

```
NEXT_PUBLIC_API_BASE=
```

> Setting `NEXT_PUBLIC_API_BASE` to empty makes the frontend call `/api/...` on the same domain. Nginx will forward `/api/*` to the backend — no CORS issues.

---

## Step 5 — Install & build frontend

```bash
cd /home/admin/repos/cuantum/cuantum-frontend
npm install
NODE_OPTIONS="--max-old-space-size=2048" npm run build
```

> The `next build` may consume significant memory. The 2 GB heap limit prevents OOM on small VPS instances. If the VPS has < 2 GB RAM, add swap first: `sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile`.

---

## Step 6 — Create PM2 ecosystem file

Create `/home/admin/repos/cuantum/ecosystem.config.cjs`:

```js
module.exports = {
  apps: [
    {
      name: 'cuantum-backend',
      cwd: '/homeadmin/repos/cuantum/cuantum-backend',
      script: 'src/index.js',
      node_args: '--max-old-space-size=2048',
      env: {
        NODE_ENV: 'production',
        RUNNER_PAUSED: 'true',
      },
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      max_memory_restart: '1G',
    },
    {
      name: 'cuantum-frontend',
      cwd: '/homeadmin/repos/cuantum/cuantum-frontend',
      script: 'node_modules/.bin/next',
      args: 'start -p 3001',
      env: {
        NODE_ENV: 'production',
        PORT: '3001',
      },
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      max_memory_restart: '512M',
    },
  ],
};
```

> Replace `/home/admin/repos/` with the actual absolute path on the VPS (e.g., `/home/deploy/`). PM2 does not expand `$USER` in `cwd` at runtime.

Start both services:

```bash
pm2 start /home/admin/repos/cuantum/ecosystem.config.cjs
pm2 save
pm2 startup systemd -u $USER --hp /home/$USER
```

> The last command generates a systemd unit so PM2 resurrects on reboot. Run the command it prints.

---

## Step 7 — Configure Nginx

Create `/etc/nginx/sites-available/cuantum`:

```nginx
server {
    listen 80;
    server_name cuantum.tuttilabs.xyz;

    # Frontend (Next.js on port 3001)
    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }

    # Backend API (Express on port 3000)
    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;

        # Increase body size for file uploads (exchange screenshots, etc.)
        client_max_body_size 10M;
    }

    # Health check alias
    location /health {
        proxy_pass http://127.0.0.1:3000/api/health;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
    }
}
```

Enable and test:

```bash
sudo ln -sf /etc/nginx/sites-available/cuantum /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default   # remove default catch-all
sudo nginx -t                                  # must say "syntax is ok" and "test is successful"
sudo systemctl reload nginx
```

---

## Step 8 — SSL via Let's Encrypt

```bash
sudo certbot --nginx -d cuantum.tuttilabs.xyz --non-interactive --agree-tos -m admin@tuttilabs.xyz
sudo systemctl reload nginx
```

> Certbot modifies the Nginx config to add HTTPS on port 443 and redirect HTTP → HTTPS. Verify auto-renewal: `sudo certbot renew --dry-run`.

---

## Step 9 — Open firewall ports (if not already open)

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw reload
```

---

## Step 10 — Verify

```bash
# Check PM2 processes are online
pm2 status

# Check backend health
curl -s http://127.0.0.1:3000/api/health | jq

# Check frontend renders
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:3001/

# Check full Nginx chain
curl -s https://cuantum.tuttilabs.xyz/api/health | jq
curl -s -o /dev/null -w "%{http_code}" https://cuantum.tuttilabs.xyz/

# Tail logs
pm2 logs cuantum-backend --lines 20
pm2 logs cuantum-frontend --lines 20
```

Expected results:
- `pm2 status` shows both `cuantum-backend` and `cuantum-frontend` with status `online`.
- `GET /api/health` returns `{"ok":true}`.
- `GET /` returns HTTP 200.
- Both backend and frontend logs show no crash loops.

---

## Quick reference — common commands

```bash
pm2 restart all                  # restart both
pm2 logs                         # tail all logs
pm2 logs cuantum-backend         # backend only
pm2 flush                        # clear logs
sudo nginx -t && sudo systemctl reload nginx   # reload nginx
sudo tail -f /var/log/nginx/error.log          # nginx errors
```

---

## Quick reference — update deployment

When you SCP new code to the VPS:

```bash
# Backend
cd /home/admin/repos/cuantum/cuantum-backend
npm install --omit=dev         # if deps changed
pm2 restart cuantum-backend

# Frontend
cd /home/admin/repos/cuantum/cuantum-frontend
npm install --omit=dev         # if deps changed
NODE_OPTIONS="--max-old-space-size=2048" npm run build
pm2 restart cuantum-frontend
```

---

## Notes

- **CORS:** The backend CORS allowlist in `cuantum-backend/src/index.js` already includes `https://cuantum.tuttilabs.xyz`. However, with Nginx reverse-proxying everything on the same domain, CORS is effectively bypassed — the browser sees a single origin. The allowlist entry is a safety net for direct API access (SSE streams, external tools).
- **Port 3000** (backend) and **port 3001** (frontend) are bound to `127.0.0.1` only — not exposed to the internet. Only Nginx on ports 80/443 is public.
- **MongoDB:** If using a remote Atlas cluster, whitelist the VPS IP in Atlas Network Access. Update `MONGODB_URI` in the backend `.env` accordingly.
- **Memory:** The backend is started with `--max-old-space-size=2048` (2 GB heap). If the VPS has less than 4 GB RAM, reduce this to `1024` in both `ecosystem.config.cjs` and the backend start script.
