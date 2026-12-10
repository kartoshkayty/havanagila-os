#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"

es="$root/frontend/node_modules/.bin/protoc-gen-es"
go="${PROTOC_GEN_GO:-$(command -v protoc-gen-go || true)}"
if [ -z "$go" ]; then go="$root/.cache/gopath/bin/protoc-gen-go"; fi
[ -x "$es" ] || { echo 'Run npm ci --prefix frontend first.' >&2; exit 1; }
[ -x "$go" ] || {
  echo 'Install protoc-gen-go@v1.36.12 and put it on PATH or set PROTOC_GEN_GO to its absolute path.' >&2
  exit 1
}
mkdir -p frontend/src/protocol backend/internal/protocol
protoc -I protocol \
  --plugin=protoc-gen-es="$es" --es_out=frontend/src/protocol --es_opt=target=ts \
  --plugin=protoc-gen-go="$go" --go_out=backend/internal/protocol --go_opt=paths=source_relative \
  protocol/craft.proto
