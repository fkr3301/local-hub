#!/usr/bin/env sh
# local-hub launcher for macOS / Linux.
set -eu
cd "$(dirname "$0")"
exec "${LOCAL_HUB_NODE:-node}" server.mjs
