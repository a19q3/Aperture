#!/usr/bin/env bash
# Restart the detached testnet faucet retry loop.
#
# Kept in a file (rather than inline) so the patterns below never appear in the
# caller's own command line, which would make pgrep/pkill match the caller.
#
# Matching on the process *name* does not work: Node 26 renames itself to
# `node-MainThread`, so `pgrep -x node` finds nothing. Match the full command
# line instead, and use the PID file for the common case.
set -u
cd "$(dirname "$0")/../.." || exit 1

pidfile=fiber/nodes/logs/funder.pid

if [ -f "$pidfile" ]; then
  pid=$(cat "$pidfile" 2>/dev/null || true)
  if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null && echo "stopped funder pid $pid"
  fi
  rm -f "$pidfile"
fi

# Catch loops started before the PID file existed, or orphaned children.
# $$ and $PPID are skipped; pgrep never matches itself, and this script's own
# command line does not contain the pattern below.
for pid in $(pgrep -f "fiber/scripts/fund-testnet.ts" 2>/dev/null); do
  [ "$pid" = "$$" ] && continue
  [ "$pid" = "${PPID:-0}" ] && continue
  kill "$pid" 2>/dev/null && echo "stopped stray funder pid $pid"
done

sleep 1
mkdir -p fiber/nodes/logs
nohup fiber/scripts/run-funder.sh >> fiber/nodes/logs/fund-testnet.log 2>&1 &
echo "funder started pid $!"
