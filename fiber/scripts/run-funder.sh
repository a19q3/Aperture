#!/usr/bin/env bash
# Detached launcher for the testnet faucet retry loop.
# Records its own PID so restart-funder.sh can stop it deterministically.
# `exec` keeps the PID: this shell *becomes* npx.
cd "$(dirname "$0")/../.." || exit 1
mkdir -p fiber/nodes/logs
echo $$ > fiber/nodes/logs/funder.pid
exec npx tsx fiber/scripts/fund-testnet.ts --watch
