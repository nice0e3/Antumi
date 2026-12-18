import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { BRIDGE_DEFAULT_PORT } from './bridge-protocol'

// The script that installs the bridge on a Linux server (docs/MOBILE.md): the bundled bridge-server.mjs
// rides inside it, so the server needs no download beyond Node.js from its own package manager.
// Running it again upgrades in place; /var/lib/antumi-bridge, the bridge's data, is kept.
// The bridge imports this too (`antumi-bridge install-script`), so nothing here may pull in zod or protocol.
//
// The admin socket: the service runs as a DynamicUser, whose uid and gid exist only while it runs,
// so no one else could be given its group. Instead the script makes a static system group,
// antumi-bridge-admin, and the unit adds it with SupplementaryGroups=; the bridge hands the socket
// to that group (--admin-group) with mode 0660, so root and the group's members (another
// service's account, say) can open it. RuntimeDirectoryMode=0711 lets them reach it without
// listing the directory. The group cannot be called antumi-bridge: a group of the unit's name
// with no user of that name stops a DynamicUser unit from starting (217/USER).

// Packaged, the bundle sits beside core's; from source, where the desktop's bundle step puts it.
export function bridgeBundlePath(): string {
  const fromSource = import.meta.url.endsWith('.ts')
  return fileURLToPath(new URL(fromSource ? '../../desktop/out/backend/bridge-server.mjs' : './bridge-server.mjs', import.meta.url))
}

export function bridgeInstallScript(bundle: Uint8Array, port = BRIDGE_DEFAULT_PORT): string {
  const packed = gzipSync(bundle, { level: 9 }).toString('base64').replace(/.{1,76}/g, '$&\n').trimEnd()
  return [
    `bash <<'ANTUMI_BRIDGE'`,
    '# Antumi bridge: passes phones\' encrypted connections on to their computers. Safe to run again.',
    'set -e',
    // The port: what the server's owner exported before running this, else the one the service
    // already has, so an upgrade never moves a bridge phones were told about, else the default.
    'UNIT=/etc/systemd/system/antumi-bridge.service',
    'PORT="${ANTUMI_BRIDGE_PORT:-}"',
    'if [ -z "$PORT" ] && [ -f "$UNIT" ]; then',
    '  PORT=$(sed -n "s/^ExecStart=.* --port \\([0-9][0-9]*\\).*/\\1/p" "$UNIT" | head -n 1)',
    'fi',
    `PORT="\${PORT:-${port}}"`,
    'case "$PORT" in *[!0-9]*) PORT=0 ;; esac',
    'if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then echo "ANTUMI_BRIDGE_PORT must be a port from 1 to 65535."; exit 1; fi',
    // A Node already there is used as it is, never replaced: something else on the server may need it.
    'if ! command -v node >/dev/null 2>&1; then',
    '  if command -v apt-get >/dev/null 2>&1; then apt-get update && apt-get install -y nodejs',
    '  elif command -v dnf >/dev/null 2>&1; then dnf module install -y nodejs:20 || dnf module install -y nodejs:18 || dnf install -y nodejs',
    '  else yum install -y nodejs',
    '  fi',
    'fi',
    'if ! command -v node >/dev/null 2>&1; then echo "Could not install Node.js: install Node.js 14 or later, then run this again."; exit 1; fi',
    'if [ "$(node -p \'process.versions.node.split(".")[0]\')" -lt 14 ]; then',
    '  echo "Found Node.js $(node -v) at $(command -v node); the Antumi bridge needs 14 or later. Upgrade it, then run this again."',
    '  exit 1',
    'fi',
    'getent group antumi-bridge-admin >/dev/null 2>&1 || groupadd --system antumi-bridge-admin',
    'mkdir -p /opt/antumi-bridge',
    `base64 -d <<'BUNDLE' | gunzip > /opt/antumi-bridge/bridge-server.mjs.partial`,
    packed,
    'BUNDLE',
    'mv /opt/antumi-bridge/bridge-server.mjs.partial /opt/antumi-bridge/bridge-server.mjs',
    'cat > "$UNIT" <<EOF',
    '[Unit]',
    'Description=Antumi bridge',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    `ExecStart=$(command -v node) /opt/antumi-bridge/bridge-server.mjs --port $PORT --data /var/lib/antumi-bridge --admin-group antumi-bridge-admin`,
    'Restart=always',
    'RestartSec=3',
    'DynamicUser=yes',
    'StateDirectory=antumi-bridge',
    'RuntimeDirectory=antumi-bridge',
    'RuntimeDirectoryMode=0711',
    'SupplementaryGroups=antumi-bridge-admin',
    'NoNewPrivileges=yes',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    'EOF',
    // The command line for the running bridge: antumi-bridge list, rename, remove...
    'cat > /usr/local/bin/antumi-bridge.partial <<EOF',
    '#!/bin/sh',
    'exec $(command -v node) /opt/antumi-bridge/bridge-server.mjs --admin /run/antumi-bridge/admin.sock "\\$@"',
    'EOF',
    'chmod 755 /usr/local/bin/antumi-bridge.partial',
    'mv /usr/local/bin/antumi-bridge.partial /usr/local/bin/antumi-bridge',
    'systemctl daemon-reload',
    'systemctl enable antumi-bridge',
    'systemctl restart antumi-bridge',
    'if systemctl is-active -q firewalld 2>/dev/null; then',
    '  firewall-cmd --permanent --add-port=$PORT/tcp',
    '  firewall-cmd --reload',
    'fi',
    'if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then',
    '  ufw allow $PORT/tcp',
    'fi',
    'sleep 1',
    'systemctl is-active antumi-bridge',
    `echo "Done, on TCP $PORT: allow it in your cloud provider's firewall or security group too."`,
    'echo "Manage it with: antumi-bridge status (antumi-bridge help lists the rest)."',
    'ANTUMI_BRIDGE',
    ''
  ].join('\n')
}

export async function readBridgeBundle(): Promise<Uint8Array> {
  return readFile(bridgeBundlePath())
}
