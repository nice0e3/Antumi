#!/bin/sh
# Starts the Antumi host as a user process. Keep this terminal open, or run it in a background tab.
# --autostart: run from the ~/.zshrc block, detached by it; starts only when no host of the
# exported version answers, logs to ~/.antumi/logs/host.log, and exits when one does.
set -eu

MODE=run
case "${1:-}" in
  --autostart) MODE=autostart ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; exit 2 ;;
esac

# A shell started without HOME still gets the runtime from the home that holds .antumi.
if [ -z "${HOME:-}" ]; then
  dir=$(cd "$(dirname "$0")" && pwd)
  while [ "$dir" != "/" ] && [ ! -d "$dir/.antumi" ]; do dir=$(dirname "$dir"); done
  HOME="$dir"
  export HOME
fi

# The terminal the block runs in closes in a blink; the log is where a failed autostart leaves
# its trace. No log directory, no log — the start must not fail over it.
if [ "$MODE" = autostart ]; then
  if mkdir -p "$HOME/.antumi/logs" 2>/dev/null; then
    exec >>"$HOME/.antumi/logs/host.log" 2>&1
  else
    exec >/dev/null 2>&1
  fi
fi

NODE="${ANTUMI_NODE:-}"
if [ -z "$NODE" ]; then NODE="${HOMEBREW_PREFIX:-$HOME/.harmonybrew}/bin/node"; fi
if [ ! -x "$NODE" ]; then NODE="${HOMEBREW_PREFIX:-$HOME/.harmonybrew}/opt/node@24/bin/node"; fi
if [ ! -x "$NODE" ]; then NODE=$(command -v node 2>/dev/null || true); fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "Node.js is required. Install it with: brew install node" >&2
  exit 1
fi

RUNTIME="$HOME/.antumi/runtime"
VERSION=$(cat "$RUNTIME/current" 2>/dev/null || true)
if [ -z "$VERSION" ]; then
  echo "Antumi runtime is not exported yet. Open the Antumi app first." >&2
  exit 1
fi

HOST="$RUNTIME/versions/$VERSION/backend/host.mjs"
if [ ! -f "$HOST" ]; then
  echo "Antumi runtime $VERSION is incomplete. Reopen the Antumi app to export it again." >&2
  exit 1
fi

# host.json is written only after core answers, so connectable ports mean a live host — but only
# one of the exported version is worth keeping: a host left by an older runtime serves a page the
# app refuses to load, and a web server whose core died serves nothing at all.
if [ "$MODE" = autostart ]; then
  PROBE='const fs = require("node:fs"); const net = require("node:net"); const fail = () => process.exit(1); let file; try { file = JSON.parse(fs.readFileSync(process.argv[1], "utf8")) } catch { fail() } const core = file && file.core; if (!Number.isInteger(file && file.webPort) || !Number.isInteger(core && core.port)) fail(); if (core.version !== process.argv[2]) fail(); const live = (port) => new Promise((resolve) => { const socket = net.connect(port, "127.0.0.1"); socket.setTimeout(800, () => { socket.destroy(); resolve(false) }); socket.once("connect", () => { socket.destroy(); resolve(true) }); socket.once("error", () => { socket.destroy(); resolve(false) }) }); Promise.all([live(file.webPort), live(core.port)]).then((ok) => process.exit(ok[0] && ok[1] ? 0 : 1))'
  if [ -f "$HOME/.antumi/host.json" ] && "$NODE" -e "$PROBE" "$HOME/.antumi/host.json" "$VERSION"; then
    exit 0
  fi
fi

ANTUMI_HOME="$HOME/.antumi" exec "$NODE" "$HOST" </dev/null
