#!/usr/bin/env bash
# Ubuntu 22.04/24.04 VPS. Run from the project folder:  sudo bash asterisk/install.sh
set -e
[ "$EUID" -eq 0 ] || { echo "Run with sudo: sudo bash asterisk/install.sh"; exit 1; }
cd "$(dirname "$0")"
[ -f pbx.json ] || { echo "Create asterisk/pbx.json first (copy pbx.example.json and fill it)"; exit 1; }
apt-get update -y && apt-get install -y asterisk
node gen-config.js
for f in ari.conf http.conf pjsip.conf extensions.conf; do [ -f /etc/asterisk/$f ] && cp -n /etc/asterisk/$f /etc/asterisk/$f.bak; done
cp out/ari.conf /etc/asterisk/ari.conf
cp out/http.conf /etc/asterisk/http.conf
cp out/pjsip_voicedesk.conf /etc/asterisk/pjsip_voicedesk.conf
cp out/extensions_voicedesk.conf /etc/asterisk/extensions_voicedesk.conf
grep -q pjsip_voicedesk /etc/asterisk/pjsip.conf 2>/dev/null || echo '#include pjsip_voicedesk.conf' >> /etc/asterisk/pjsip.conf
grep -q extensions_voicedesk /etc/asterisk/extensions.conf 2>/dev/null || echo '#include extensions_voicedesk.conf' >> /etc/asterisk/extensions.conf
mkdir -p /var/spool/asterisk/recording && chown -R asterisk:asterisk /var/spool/asterisk/recording
systemctl enable asterisk && systemctl restart asterisk
sleep 3
echo "---- registration status (should say Registered) ----"
asterisk -rx "pjsip show registrations" || true
echo
echo "Firewall: allow UDP 5060 and UDP 10000-20000 (RTP). Example: ufw allow 5060/udp && ufw allow 10000:20000/udp"
echo "Then in .env set TELEPHONY=asterisk, ARI_PASSWORD, ASTERISK_RECORDING_DIR=/var/spool/asterisk/recording and run: npm start"
echo "The node app must be allowed to read the recording folder (run it as a user in the 'asterisk' group, or as root)."
