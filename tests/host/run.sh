#!/usr/bin/env bash
# Runs the extension-host suite in a private VS Code window on a private Xvfb
# display. ZIRAN_TEST_ENTRY, ZIRAN_TEST_MODE, ZIRAN_TEST_COMPILER and
# ZIRAN_TEST_WORKSPACE select the scenario; see tests/host/index.js.
set -euo pipefail
cd "$(dirname "$0")/../.."

entry=${ZIRAN_TEST_ENTRY:?set ZIRAN_TEST_ENTRY}
mode=${ZIRAN_TEST_MODE:?set ZIRAN_TEST_MODE}
compiler=${ZIRAN_TEST_COMPILER:?set ZIRAN_TEST_COMPILER}
workspace=${ZIRAN_TEST_WORKSPACE:?set ZIRAN_TEST_WORKSPACE}

root=$(pwd)
data=$(mktemp -d "${TMPDIR:-/tmp}/ziran-extension-host.XXXXXX")
cleanup() { rm -rf "$data"; }
trap cleanup EXIT

export ZIRAN_TEST_USER_DATA="$data/user"
mkdir -p "$ZIRAN_TEST_USER_DATA"
mkdir -p "$ZIRAN_TEST_USER_DATA/User"
node - "$ZIRAN_TEST_USER_DATA/User/settings.json" "$compiler" "${ZIRAN_TEST_EMCC-${EMCC-}}" <<'JS'
const fs = require('node:fs');
const [file, command, emcc] = process.argv.slice(2);
fs.writeFileSync(file, JSON.stringify({ 'workbench.startupEditor': 'none', 'ziran.command': command, 'ziran.emcc': emcc }));
JS

env -u DISPLAY -u WAYLAND_DISPLAY -u XAUTHORITY -u DBUS_SESSION_BUS_ADDRESS \
  -u ELECTRON_RUN_AS_NODE \
  HARMONY_DESKTOP_RECOVERY=0 \
  xvfb-run -a "$(dirname "$(readlink -f "$(command -v codium)")")/../codium" \
    --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader \
    --extensionDevelopmentPath="$root" \
    --extensionTestsPath="$root/tests/host" \
    --user-data-dir="$ZIRAN_TEST_USER_DATA" \
    --disable-extensions \
    --disable-workspace-trust \
    --disable-updates \
    --new-window "$workspace"
