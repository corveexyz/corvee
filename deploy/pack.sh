#!/usr/bin/env bash
# Pack the runtime bundle for deploy-vps.sh: fresh web build + only what serve.mjs needs at runtime.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build >/dev/null
extra=""
[ -f data/research.json ] && extra="data/research.json"
tar -czf deploy/corvee-deploy.tgz serve.mjs server cli/lib web web-launched contracts/out $extra
ls -la deploy/corvee-deploy.tgz
