#!/usr/bin/env bash
# Linux x86-64, upstream portable releases. No sudo or changes to existing nodes.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $(uname -s):$(uname -m) != Linux:x86_64 ]]; then
  echo 'Use the native installation instructions in docs/08-review.md for your platform.' >&2
  exit 1
fi
for cmd in curl tar sha256sum mktemp install; do command -v "$cmd" >/dev/null; done
mkdir -p fiber/bin
tmp=$(mktemp -d fiber/bin/.install.XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
ckb=ckb_v0.202.0_x86_64-unknown-linux-gnu-portable
fnn=fnn_v0.10.1-x86_64-linux-portable
check() {
  printf '%s  %s\n' "$1" "$2" | sha256sum --check --status
}
fetch() {
  local name=$1
  if [[ ! -f "$tmp/$name.tar.gz" ]]; then
    curl --fail --location --proto '=https' --proto-redir '=https' --retry 3 --max-time 180 \
      "https://github.com/nervosnetwork/$2/releases/download/$3/$name.tar.gz" -o "$tmp/$name.tar.gz"
  fi
  check "$4" "$tmp/$name.tar.gz" || { echo "Invalid archive checksum for $name" >&2; exit 1; }
}
prepare() {
  local tool=$1 digest=$2 member=$3 archive=$4
  if [[ -e fiber/bin/$tool ]]; then
    check "$digest" "fiber/bin/$tool" && [[ -x fiber/bin/$tool ]] || {
      echo "Existing fiber/bin/$tool differs or is not executable. Preserved it. Use a fresh checkout." >&2
      exit 1
    }
    return
  fi
  if [[ $archive == "$ckb" ]]; then
    fetch "$ckb" ckb v0.202.0 022b13461d081f872ec2665510861d88ecc3f5c11d0aae5a75d646251add23ec
  else
    fetch "$fnn" fiber v0.10.1 a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7
  fi
  tar -xOzf "$tmp/$archive.tar.gz" "$member" > "$tmp/$tool"
  check "$digest" "$tmp/$tool" || { echo "Invalid executable checksum for $tool" >&2; exit 1; }
}
prepare ckb d85d74034231a4f68ea57e5b3fbe99e66736e08e108d7afeb32c0503d527e0b6 "$ckb/ckb" "$ckb"
prepare ckb-cli 1f359467de3f208808530f47d03c09983c911ab041a3ae31210aef6aacca00aa "$ckb/ckb-cli" "$ckb"
prepare fnn 07774eb9a53ca969fd96440b4a852530ad31039ed536cf5fa63d2f97d3817368 fnn "$fnn"
for tool in ckb ckb-cli fnn; do
  if [[ -f "$tmp/$tool" ]]; then install -m 755 "$tmp/$tool" "fiber/bin/$tool"; fi
  "fiber/bin/$tool" --version
done
