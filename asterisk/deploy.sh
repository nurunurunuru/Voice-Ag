#!/usr/bin/env bash
# One-command setup on a fresh Ubuntu VPS.
# Usage (inside the project folder, after copying .env and asterisk/pbx.json):  sudo bash asterisk/deploy.sh
set -e
[ "$EUID" -eq 0 ] || { echo "Run with sudo: sudo bash asterisk/deploy.sh"; exit 1; }
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env in $(pwd). Copy your .env here first."; exit 1; }
[ -f asterisk/pbx.json ] || { echo "Missing asterisk/pbx.json. Copy asterisk/pbx.example.json to asterisk/pbx.json and fill it."; exit 1; }

# 1. Node.js 20
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 18 ]; then
  apt-get update -y && apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

# 2. Asterisk + config for your PBX extension(s)
bash asterisk/install.sh

# 3. App dependencies
npm install --omit=dev

# 4. Run the app as a service (starts on reboot, restarts if it crashes)
cat > /etc/systemd/system/voicedesk.service <<UNIT
[Unit]
Description=Voice Desk
After=network.target asterisk.service

[Service]
WorkingDirectory=$(pwd)
ExecStart=$(command -v node) server.js
Restart=always
User=root

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable voicedesk
systemctl restart voicedesk

# 5. Firewall (keeps SSH open first so you are not locked out)
ufw allow 22/tcp; ufw allow 3000/tcp; ufw allow 5060/udp; ufw allow 10000:20000/udp
ufw --force enable

echo
echo "DONE. Dashboard: http://$(curl -s ifconfig.me 2>/dev/null || echo YOUR_SERVER_IP):3000"
echo "Check the app log with:  journalctl -u voicedesk -f"
echo "Check the PBX login with: asterisk -rx 'pjsip show registrations'"
