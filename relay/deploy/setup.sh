#!/usr/bin/env bash
# One-time setup of the Fractal Units relay on dyss, as root:
#   ssh -t dyss sudo bash ~/fu-relay/setup.sh
# Installs the systemd service and the nginx site for fu.dyss.net, gets a
# certificate from Let's Encrypt, and checks that the relay answers. Safe to
# run again. Touches nothing of the other sites: nginx is only reloaded if
# its configuration test passes.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

echo "== service"
install -m 644 "$here/fu-relay.service" /etc/systemd/system/fu-relay.service
systemctl daemon-reload
systemctl enable --now fu-relay.service
systemctl restart fu-relay.service
sleep 1
systemctl is-active fu-relay.service

echo "== nginx site"
install -m 644 "$here/fu.dyss.net.conf" /etc/nginx/sites-available/fu.dyss.net
ln -sf /etc/nginx/sites-available/fu.dyss.net /etc/nginx/sites-enabled/fu.dyss.net
nginx -t
systemctl reload nginx

echo "== certificate"
if [ ! -e /etc/letsencrypt/live/fu.dyss.net/fullchain.pem ]; then
  # Uses this server's existing Let's Encrypt account (the other sites' certificates).
  certbot --nginx -d fu.dyss.net --non-interactive --redirect
fi
nginx -t
systemctl reload nginx

echo "== check"
curl -fsS https://fu.dyss.net/ && echo "relay is up"
