#!/bin/sh
# Test shim around the checkout compiler: exports the official Emscripten
# environment so extension-host builds with native modules can run even when
# VS Code's extension host strips PATH. Production installs rely on the user's
# own environment and ziran.command.
set -eu
emsdk=${ZIRAN_TEST_EMSDK:-/mnt/storage/emsdk}
if [ -x "$emsdk/upstream/emscripten/emcc" ]; then
  EMCC=${EMCC:-$emsdk/upstream/emscripten/emcc}
  EM_CONFIG=${EM_CONFIG:-$emsdk/.emscripten}
  EMSDK=${EMSDK:-$emsdk}
  export EMCC EM_CONFIG EMSDK
fi
exec "${ZIRAN_TEST_REAL_COMPILER:-/mnt/storage/Projects/ziran/ziran}" "$@"
