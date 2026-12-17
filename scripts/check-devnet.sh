#!/usr/bin/env bash
# Run the committed release in an empty directory with its own network and PID
# namespace. All chain, application and browser state stays under that directory.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
for command in git unshare ip curl pnpm node tar; do command -v "$command" >/dev/null; done
unshare -Urnpf --mount-proc true
root=$(mktemp -d "${TMPDIR:-/tmp}/aperture-review.XXXXXXXX")
echo "Reviewing $(git rev-parse HEAD) in $root"
mkdir "$root/.app"
git archive HEAD | tar -xf - -C "$root/.app"
cd "$root/.app"
pnpm install --frozen-lockfile
pnpm fiber:install
pnpm typecheck
pnpm build
pnpm --filter @aperture/web exec playwright install chromium
# Chromium's ICE agent needs a default interface. This one never forwards packets.
unshare -Urnpf --mount-proc bash -eu <<'REVIEW'
ip link set lo up
ip link add eth0 type dummy
ip address add 10.0.2.15/24 dev eth0
ip link set eth0 up
ip route add default dev eth0
export APERTURE_NETWORK=devnet APERTURE_BIND_HOST=127.0.0.1 APERTURE_PRINT_TOKENS=0
trap 'pnpm devnet:down || true' EXIT
pnpm devnet:up
pnpm fiber:status
for suite in browser protocol pair; do
  (
    out="$PWD/../$suite"
    export APERTURE_DATA_DIR="$out/data" PORT=8891
    mkdir -p "$out"
    base="http://127.0.0.1:$PORT"
    node node_modules/tsx/dist/cli.mjs server/src/index.ts > "$out/server.log" 2>&1 &
    pid=$!
    hosts=""
    cleanup() {
      if [[ -n $hosts ]]; then kill "$hosts" || true; wait "$hosts" || true; fi
      kill "$pid" || true
      wait "$pid" || true
    }
    trap cleanup EXIT
    for i in {1..30}; do
      if curl -fs "$base/api/health" >/dev/null; then break; fi
      sleep 1
    done
    curl -fsS "$base/api/network" | node -e '
      const data=JSON.parse(require("fs").readFileSync(0,"utf8"));
      if (data.profile!=="devnet" || !data.ready) throw Error(data.note)'
    # Deep links must serve the same entry even under a hidden checkout path.
    curl -fsS "$base/captures" | cmp - web/dist/index.html
    case $suite in
      browser) node web/scripts/drive.mjs --base "$base" --width 1440 --token-file "$APERTURE_DATA_DIR/renter-token.txt" --out "$out" ;;
      protocol) pnpm exec tsx server/scripts/lease-lifecycle.ts --base "$base" --token-file "$APERTURE_DATA_DIR/renter-token.txt" --admin-token-file "$APERTURE_DATA_DIR/admin-token.txt" --evidence "$out/protocol.json" ;;
      pair)
        APERTURE_PROFILES="$out/profiles" node web/scripts/photographic-hosts.mjs "$PORT" > "$out/hosts.log" 2>&1 &
        hosts=$!
        for i in {1..45}; do
          if [[ $(grep -c 'online at' "$out/hosts.log") == 2 ]]; then break; fi
          sleep 1
        done
        node web/scripts/other-half.mjs "http://localhost:$PORT" "$out" ;;
    esac
  )
done
REVIEW
echo "Checks passed. Private test data and reports are in $root."
