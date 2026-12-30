#!/usr/bin/env bash
# Full booking in a real browser (phone + desktop sizes) against a local copy of the site and API.
# Runs before every deploy (GitHub Actions) and can be run by hand: bash tests/run_browser_test.sh
set -euo pipefail
cd "$(dirname "$0")/.."
deno run -A tests/dev_server.ts > /tmp/dev.log 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT
for i in $(seq 1 60); do curl -s -o /dev/null http://localhost:8787/ && [ -f /tmp/qr_forged.txt ] && break; sleep 1; done
python3 tests/make_qr_images.py
TZ=Asia/Kolkata python3 tests/browser_test.py /tmp/shots
