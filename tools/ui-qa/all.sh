#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
exec python3 tools/qa/run.py browser "$@"
