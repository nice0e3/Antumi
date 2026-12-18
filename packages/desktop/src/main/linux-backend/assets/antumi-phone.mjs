// Installed by the Antumi desktop app at ~/.antumi/bin/antumi-phone.mjs. A phone runs this over
// SSH: it starts the installed backend if needed and pairs the phone through the core's own API.
// Only the fixed subcommands below exist, and it never installs, tidies or starts a second core.

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const home = process.env.ANTUMI_HOME || path.join(process.env.HOME || '', '.antumi')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
const fail = (code, message) => {
  emit({ event: 'error', code, message })
  process.exit(1)
}

function backendDirs() {
  try {
    return readdirSync(path.join(home, 'backend')).flatMap((name) => {
      const dir = path.join(home, 'backend', name)
      const ready = path.join(dir, '.ready')
      if (!existsSync(ready) || !existsSync(path.join(dir, 'backend-control.mjs'))) return []
      return [{ name, dir, mtime: statSync(ready).mtimeMs }]
    }).sort((a, b) => b.mtime - a.mtime)
  } catch {
    return []
  }
}

const newest = () => backendDirs()[0] || null
// A folder is <version>-<archive sha256 first 12>; versions may themselves contain a hyphen.
const versionOf = (name) => name.replace(/-[0-9a-f]{12}$/, '')

function control(dir, args) {
  const result = spawnSync(process.execPath, [path.join(dir, 'backend-control.mjs'), ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: process.env
  })
  if (result.error || result.status !== 0) return null
  const line = String(result.stdout || '').trim().split('\n').at(-1) || ''
  try {
    return JSON.parse(line)
  } catch {
    return null
  }
}

function endpoint() {
  const found = newest()
  if (!found) return null
  const answer = control(found.dir, ['endpoint'])
  return answer?.endpoint
    ? { ...answer.endpoint, version: versionOf(found.name), dir: found.dir }
    : null
}

async function waitEndpoint(ms) {
  const until = Date.now() + ms
  do {
    const found = endpoint()
    if (found) return found
    await sleep(500)
  } while (Date.now() < until)
  return null
}

function launch(dir, name) {
  const logs = path.join(home, 'logs')
  const script = [
    'logs=$1; name=$2; shift 2',
    'mkdir -p -m 700 "$logs"',
    'cd "$HOME"',
    'if command -v setsid > /dev/null 2>&1; then',
    '  setsid nohup "$@" >> "$logs/$name.log" 2>&1 < /dev/null &',
    'else',
    '  nohup "$@" >> "$logs/$name.log" 2>&1 < /dev/null &',
    'fi'
  ].join('\n')
  const env = { ...process.env, ANTUMI_MCP_JS: path.join(dir, 'mcp.mjs') }
  const result = spawnSync('/bin/sh', ['-c', script, 'sh', logs, name, process.execPath, path.join(dir, `${name}.mjs`)], {
    env,
    stdio: 'ignore',
    timeout: 15_000
  })
  if (result.error || result.status !== 0) fail('ERR_BACKEND_START', `Could not start ${name}`)
}

async function start() {
  const running = endpoint()
  if (running) return running
  const found = newest()
  if (!found) fail('ERR_BACKEND_MISSING', 'Antumi is not installed on this computer')
  const version = versionOf(found.name)
  const prepared = control(found.dir, ['prepare', version])
  if (!prepared || !Array.isArray(prepared.start)) {
    fail('ERR_BACKEND_START', 'The installed Antumi backend could not be prepared')
  }
  for (const name of prepared.start) {
    if (name === 'daemon' || name === 'core') launch(found.dir, name)
  }
  const started = await waitEndpoint(60_000)
  if (!started) fail('ERR_BACKEND_START', `Antumi did not start; see ${path.join(home, 'logs', 'core.log')}`)
  return started
}

function rpc(ep) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${ep.port}/?token=${encodeURIComponent(ep.token)}`)
    let next = 0
    const waiting = new Map()
    const timeout = setTimeout(() => {
      socket.close()
      reject(new Error('core did not answer'))
    }, 15_000)
    socket.onerror = () => {
      clearTimeout(timeout)
      reject(new Error('cannot reach core'))
    }
    socket.onopen = () => {
      clearTimeout(timeout)
      const call = (method, params = {}) => new Promise((done, bad) => {
        const id = ++next
        const timer = setTimeout(() => {
          waiting.delete(id)
          bad(new Error(`${method} did not answer`))
        }, 15_000)
        waiting.set(id, { done, bad, timer })
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      })
      socket.onmessage = (event) => {
        let frame
        try {
          frame = JSON.parse(String(event.data))
        } catch {
          return
        }
        if (typeof frame.id !== 'number') return
        const pending = waiting.get(frame.id)
        if (!pending) return
        waiting.delete(frame.id)
        clearTimeout(pending.timer)
        if (frame.error) pending.bad(new Error(frame.error.message || 'core error'))
        else pending.done(frame.result)
      }
      void call('system.hello', { protocolVersion: 1 }).then(
        () => resolve({ call, close: () => socket.close() }),
        (error) => reject(error)
      )
    }
  })
}

// The gateway may be off while phone access is already enabled in settings.
async function runningPhone() {
  const ep = await start()
  const client = await rpc(ep)
  const initial = await client.call('mobile.status', {})
  // Phone access is the user's switch on the computer; a phone must not turn it on.
  if (!initial.enabled) {
    client.close()
    fail('ERR_PHONE_ACCESS_OFF', 'Phone access is off on the computer. Turn it on there first.')
  }
  if (initial.state !== 'running') await client.call('mobile.setEnabled', { enabled: true })
  const until = Date.now() + 30_000
  do {
    const status = await client.call('mobile.status', {})
    if (status.state === 'running') return { client, status }
    if (status.state === 'failed') {
      client.close()
      fail('ERR_GATEWAY', status.error || 'The phone gateway failed to start')
    }
    await sleep(500)
  } while (Date.now() < until)
  client.close()
  fail('ERR_GATEWAY', 'The phone gateway did not start')
}

async function pair(access) {
  const { client } = await runningPhone()
  try {
    const pairing = await client.call('mobile.beginPairing', {})
    emit({ event: 'pairing', id: pairing.id, uri: pairing.uri })
    confirmLater(pairing.id, access)
    emit({ event: 'armed', id: pairing.id })
  } finally {
    client.close()
  }
}

// Off this SSH session: the phone needs time to open the tunnel and finish the handshake.
function confirmLater(id, access) {
  const logs = path.join(home, 'logs')
  const script = [
    'logs=$1; shift',
    'mkdir -p -m 700 "$logs"',
    'cd "$HOME"',
    'if command -v setsid > /dev/null 2>&1; then',
    '  setsid nohup "$@" >> "$logs/antumi-phone.log" 2>&1 < /dev/null &',
    'else',
    '  nohup "$@" >> "$logs/antumi-phone.log" 2>&1 < /dev/null &',
    'fi'
  ].join('\n')
  spawnSync('/bin/sh', ['-c', script, 'sh', logs, process.execPath, process.argv[1], 'pair-confirm', '--id', id, '--access', access], {
    stdio: 'ignore',
    timeout: 15_000
  })
}

async function confirmPairing(id, access) {
  const ep = endpoint()
  if (!ep) fail('ERR_BACKEND_MISSING', 'Antumi is not running')
  const client = await rpc(ep)
  try {
    const until = Date.now() + 90_000
    do {
      const status = await client.call('mobile.status', {})
      const pairing = status.pairing
      if (!pairing || pairing.id !== id) fail('ERR_PAIRING_GONE', 'The pairing closed before the phone connected')
      if (pairing.request) {
        await client.call('mobile.confirmPairing', { pairingId: id, access })
        return
      }
      await sleep(500)
    } while (Date.now() < until)
    await client.call('mobile.cancelPairing', {}).catch(() => {})
    fail('ERR_PAIRING_TIMEOUT', 'The phone did not finish pairing in time')
  } finally {
    client.close()
  }
}

function argValue(args, name, fallback) {
  const index = args.indexOf(name)
  const value = index >= 0 ? args[index + 1] : undefined
  return value === undefined ? fallback : value
}

async function main() {
  const args = process.argv.slice(2)
  const [command] = args
  if (command === 'status') {
    const ep = endpoint()
    emit({ event: 'status', running: Boolean(ep), port: ep?.port ?? null, version: ep?.version ?? null })
    return
  }
  if (command === 'start') {
    const ep = await start()
    emit({ event: 'status', running: true, port: ep.port, version: ep.version })
    return
  }
  if (command === 'pair') {
    const access = argValue(args, '--access', 'operate')
    if (access !== 'operate' && access !== 'view') fail('ERR_USAGE', 'access must be operate or view')
    await pair(access)
    return
  }
  if (command === 'pair-confirm') {
    const id = argValue(args, '--id', '')
    const access = argValue(args, '--access', 'operate')
    if (!id || (access !== 'operate' && access !== 'view')) fail('ERR_USAGE', 'pair-confirm needs --id and --access')
    await confirmPairing(id, access)
    return
  }
  fail('ERR_USAGE', 'usage: antumi-phone status | start | pair --access operate|view')
}

main().catch((error) => fail('ERR_INTERNAL', error?.message || String(error)))
