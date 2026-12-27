#!/usr/bin/env bash
# Sets up Tomato on a fresh Ubuntu server, or updates it after "git pull".
# It is safe to run again: your keys in .env and your data are kept.
#
#   sudo bash deploy/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run it with sudo: sudo bash deploy/setup.sh"
  exit 1
fi

# 1. Extra memory on disk, so that a small server does not run out while building.
if [ -z "$(swapon --show)" ]; then
  echo "Adding 2 GB of swap..."
  if fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile; then
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  else
    echo "Could not add swap. Going on without it."
  fi
fi

# 2. Docker
if ! docker compose version >/dev/null 2>&1; then
  echo "Installing Docker..."
  apt-get update -q
  apt-get install -y -q docker.io docker-compose-v2
fi

# 3. The keys. They are saved only in .env on this server, and only root can read that file.
touch .env
chmod 600 .env
has() { grep -q "^$1=." .env; }
save() {
  sed -i "/^$1=/d" .env
  printf '%s=%s\n' "$1" "$2" >> .env
}
secret() { openssl rand -hex "$1"; }

if ! has DOMAIN; then
  read -rp "Your web address (like my-tomato.duckdns.org): " domain
  domain="${domain#http*://}"
  domain="${domain%%/*}"
  [ -n "$domain" ] || { echo "A web address is needed."; exit 1; }
  save DOMAIN "$domain"
fi
if ! has ADMIN_EMAIL; then
  read -rp "Email for the admin login: " email
  save ADMIN_EMAIL "$email"
fi
if ! grep -q '^GROQ_API_KEY=' .env; then
  read -rsp "Groq API key (it stays hidden; press Enter to skip): " key
  echo
  save GROQ_API_KEY "$key"
fi
has JWT_SECRET || save JWT_SECRET "$(secret 32)"
has ADMIN_PASSWORD || save ADMIN_PASSWORD "$(secret 12)"
has PAYMENT_WEBHOOK_SECRET || save PAYMENT_WEBHOOK_SECRET whsec_aiopen_r2_test
has EVAL_HOOKS || save EVAL_HOOKS true
has MOCK_PAYMENTS || save MOCK_PAYMENTS true

# 4. Build and start
echo "Building and starting. The first time takes a few minutes..."
docker compose --env-file .env -f deploy/docker-compose.yml up -d --build --wait

domain="$(sed -n 's/^DOMAIN=//p' .env)"
echo
echo "Tomato is running."
echo "  API docs:       https://$domain/docs"
echo "  Health check:   https://$domain/health   (HTTPS can need a minute the first time)"
echo "  Admin password: sudo grep ADMIN_PASSWORD .env"
