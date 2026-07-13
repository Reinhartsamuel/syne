#!/bin/bash
set -e

echo "=== Cuantum Deployment Script (Steps 7-9) ==="
echo ""

# Step 7: Configure Nginx
echo "[1/5] Creating Nginx configuration..."
sudo tee /etc/nginx/sites-available/cuantum > /dev/null << 'EOF'
server {
    listen 80;
    server_name cuantum.tuttilabs.xyz;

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

    location /api/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
        client_max_body_size 10M;
    }

    location /health {
        proxy_pass http://127.0.0.1:3000/api/health;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
    }
}
EOF

echo "[2/5] Enabling site and reloading Nginx..."
sudo ln -sf /etc/nginx/sites-available/cuantum /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx

# Step 8: SSL via Let's Encrypt
echo "[3/5] Obtaining SSL certificate..."
sudo certbot --nginx -d cuantum.tuttilabs.xyz --non-interactive --agree-tos -m admin@tuttilabs.xyz
sudo systemctl reload nginx

# Step 9: Open firewall ports
echo "[4/5] Configuring firewall..."
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw reload

# PM2 startup persistence
echo "[5/5] Setting up PM2 startup on boot..."
sudo env PATH=$PATH:/home/admin/.nvm/versions/node/v24.18.0/bin pm2 startup systemd -u admin --hp /home/admin

echo ""
echo "=== Deployment script completed successfully ==="
echo ""
echo "Next: Run verification commands to confirm everything is working."
