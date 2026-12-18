import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { MOBILE_BRIDGE_DEFAULT_PORT } from '@antumi/protocol'
import { bridgeInstallScript } from './bridge-install'
import { BRIDGE_DEFAULT_PORT } from './bridge-protocol'

describe('the bridge\'s install script', () => {
  it('has the bridge listen where phones are told it does', () => {
    expect(BRIDGE_DEFAULT_PORT).toBe(MOBILE_BRIDGE_DEFAULT_PORT)
  })

  it('carries the bundle intact, and runs it on the bridge\'s port under systemd', () => {
    const bundle = Buffer.from(`console.log(${JSON.stringify('x'.repeat(5000))})\n`)
    const script = bridgeInstallScript(bundle)
    const packed = /<<'BUNDLE' \| gunzip > [^\n]+\n([\s\S]*?)\nBUNDLE\n/.exec(script)?.[1] ?? ''
    expect(packed.split('\n').every((line) => line.length <= 76)).toBe(true)
    expect(gunzipSync(Buffer.from(packed.replace(/\n/g, ''), 'base64'))).toEqual(bundle)
    expect(script).toContain('--port $PORT --data /var/lib/antumi-bridge')
    expect(script).toContain('DynamicUser=yes')
    expect(script).toMatch(/^bash <<'ANTUMI_BRIDGE'\n[\s\S]*\nANTUMI_BRIDGE\n$/)
  })

  it('takes the port its owner exported, else the one the service already has, else the default', () => {
    const lines = bridgeInstallScript(Buffer.from('x')).split('\n')
    const at = (line: string) => lines.indexOf(line)
    expect(at('PORT="${ANTUMI_BRIDGE_PORT:-}"')).toBeGreaterThan(0)
    // The installed unit is read before it is written again.
    expect(at('if [ -z "$PORT" ] && [ -f "$UNIT" ]; then')).toBeGreaterThan(at('PORT="${ANTUMI_BRIDGE_PORT:-}"'))
    expect(at('PORT="${PORT:-7830}"')).toBeGreaterThan(at('if [ -z "$PORT" ] && [ -f "$UNIT" ]; then'))
    expect(at('cat > "$UNIT" <<EOF')).toBeGreaterThan(at('PORT="${PORT:-7830}"'))
    expect(bridgeInstallScript(Buffer.from('x'), 9000)).toContain('PORT="${PORT:-9000}"')
    for (const line of ['  firewall-cmd --permanent --add-port=$PORT/tcp', '  ufw allow $PORT/tcp']) expect(lines).toContain(line)
    expect(lines.filter((line) => line.includes('7830'))).toEqual(['PORT="${PORT:-7830}"'])
  })

  it('serves the admin socket to root and the bridge\'s group, and installs the command for it, keeping the data', () => {
    const script = bridgeInstallScript(Buffer.from('x'))
    expect(script).toContain('getent group antumi-bridge-admin >/dev/null 2>&1 || groupadd --system antumi-bridge-admin')
    expect(script).toContain('--admin-group antumi-bridge-admin')
    for (const line of ['RuntimeDirectory=antumi-bridge', 'RuntimeDirectoryMode=0711', 'SupplementaryGroups=antumi-bridge-admin', 'StateDirectory=antumi-bridge']) {
      expect(script.split('\n')).toContain(line)
    }
    expect(script).toContain('exec $(command -v node) /opt/antumi-bridge/bridge-server.mjs --admin /run/antumi-bridge/admin.sock "\\$@"')
    expect(script).toContain('mv /usr/local/bin/antumi-bridge.partial /usr/local/bin/antumi-bridge')
    // An upgrade never clears what the bridge knows.
    expect(script).not.toMatch(/rm -rf? [^\n]*\/var\/lib\/antumi-bridge/)
  })
})
