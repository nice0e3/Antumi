import { chmodSync, chownSync, lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import path from 'node:path'
import { BridgeAdminError, type BridgeRecord } from './bridge-admission'
import { validLabel } from './bridge-protocol'
import type { BridgeServer } from './bridge-server'

// The bridge's admin plane (docs/MOBILE.md): the running bridge listens on a Unix socket that only
// root and the admin group can open, one JSON request per line in and one JSON answer per line out.
// The same bundle is its command line, `bridge-server.mjs <command>`, and another program can speak the
// same protocol. Answers carry data, never text: bytes and times as integers, formatting is the
// command line's job.

export type AdminAnswer = { ok: true; [field: string]: unknown } | { ok: false; error: string; message: string }
type AdminRequest = Record<string, unknown>

const MAX_LINE = 64 * 1024

export function defaultAdminPath(data: string, env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') return '\\\\.\\pipe\\antumi-bridge-admin'
  // systemd's RuntimeDirectory= may list several, separated by colons; the bridge's is the first.
  const runtime = env.RUNTIME_DIRECTORY?.split(':')[0]
  return path.join(runtime || data, 'admin.sock')
}

// ----- The bridge's side -----

// `installScript` makes the script that would install this same bridge on another server; absent
// when the bridge is not running from its bundle.
export function bridgeAdminHandler(bridge: BridgeServer, installScript?: () => string): (request: AdminRequest) => AdminAnswer {
  const { admission } = bridge
  const computer = (id: string, record: BridgeRecord) => ({
    id,
    label: record.label ?? null,
    // What an issuer signs a pass for.
    ...(record.key ? { key: record.key } : {}),
    source: record.source ?? 'legacy',
    version: record.key ? 2 : 1,
    online: bridge.online(id),
    streams: bridge.streamCount(id),
    seenAt: record.seenAt,
    addedAt: record.addedAt ?? null,
    removed: record.removed ?? null,
    usage: bridge.meter.usage(id),
    // What was set for this computer in place of the defaults; null where the default applies.
    limit: { rate: record.limit?.rate ?? null, monthly: record.limit?.monthly ?? null },
    ...bridge.meter.rate(id),
    ...(record.passExp !== undefined ? { passExp: record.passExp } : {}),
    ...(record.issuer ? { issuer: record.issuer } : {}),
    ...(record.invite ? { invite: record.invite } : {})
  })
  const limits = () => {
    const set = admission.config.limits
    return {
      defaults: bridge.meter.defaults(),
      // As set; null where the bridge's own default applies.
      set: { rate: set?.rate ?? null, monthly: set?.monthly ?? null, slowRate: set?.slowRate ?? null }
    }
  }
  const cap = () => ({
    monthly: admission.config.cap?.monthly ?? null,
    resetDay: admission.config.cap?.resetDay ?? 1,
    rate: admission.config.cap?.rate ?? null,
    phones: bridge.meter.phonesAtOnce(),
    used: bridge.meter.bridgeUsage().bytes,
    ...bridge.meter.period()
  })
  const operations: Record<string, (request: AdminRequest) => Record<string, unknown>> = {
    status: () => {
      let online = 0
      let removed = 0
      let streams = 0
      for (const [id, record] of admission.records) {
        if (record.removed) removed++
        if (bridge.online(id)) online++
        streams += bridge.streamCount(id)
      }
      return {
        version: 2, mode: admission.mode, code: admission.hasCode(), address: admission.config.address ?? null,
        computers: admission.records.size - removed, online, removed, streams, issuers: admission.issuers().length,
        draining: bridge.meter.draining(), cap: cap(), limits: limits()
      }
    },
    mode: ({ mode }) => {
      if (mode !== undefined) {
        if (mode !== 'open' && mode !== 'token' && mode !== 'code') throw new BridgeAdminError('invalid', 'mode is open, token or code')
        admission.setMode(mode)
      }
      return { mode: admission.mode }
    },
    // What the owner's tools write into invitations; the bridge itself does not use it.
    address: ({ address }) => {
      if (address !== undefined) {
        if (address !== null && typeof address !== 'string') throw new BridgeAdminError('invalid', 'an address is host or host:port')
        admission.setAddress(address)
      }
      return { address: admission.config.address ?? null }
    },
    code: ({ set, generate, clear }) => {
      if (generate === true) {
        const code = admission.generateCode()
        const { address } = admission.config
        return { set: true, code, ...(address ? { join: `${address}#code.${code}` } : {}) }
      }
      if (clear === true) admission.clearCode()
      else if (set !== undefined) admission.setCode(set)
      return { set: admission.hasCode() }
    },
    list: ({ removed }) => ({
      computers: [...admission.records]
        .filter(([, record]) => removed === true || !record.removed)
        .map(([id, record]) => computer(id, record))
        .sort((a, b) => (a.label ?? '￿').localeCompare(b.label ?? '￿') || a.id.localeCompare(b.id))
    }),
    remove: ({ target }) => bridge.remove(text(target, 'target')),
    rename: ({ target, label }) => {
      if (!validLabel(label)) throw new BridgeAdminError('invalid', 'a name is 1 to 64 characters, without control characters or surrounding spaces')
      return admission.rename(text(target, 'target'), label)
    },
    limit: (request) => {
      const change = { rate: request.rate, monthly: request.monthly }
      if (request.default === true) {
        bridge.meter.setDefaults({ ...change, slowRate: request.slowRate })
        return limits()
      }
      const id = admission.find(text(request.target, 'target'))
      bridge.meter.setLimit(id, change)
      return computer(id, admission.records.get(id)!)
    },
    cap: (request) => {
      bridge.meter.setCap({ monthly: request.monthly, resetDay: request.resetDay, rate: request.rate, phones: request.phones })
      return { cap: cap(), draining: bridge.meter.draining() }
    },
    issuer: ({ add, remove, name, invites }) => {
      if (add !== undefined) {
        if (name !== undefined && typeof name !== 'string') throw new BridgeAdminError('invalid', 'a name is 1 to 64 characters, without control characters or surrounding spaces')
        if (invites !== undefined && typeof invites !== 'boolean') throw new BridgeAdminError('invalid', 'invites is true or false')
        admission.addIssuer(text(add, 'add'), name, invites)
      } else if (remove !== undefined) {
        bridge.removeIssuer(text(remove, 'remove'))
      }
      return { issuers: admission.issuers() }
    },
    grant: (request) => {
      const target = text(request.target, 'target')
      return request.clear === true ? bridge.clearGrant(target) : bridge.grant(target, { pass: request.pass, exp: request.exp, nodes: request.nodes })
    },
    grants: () => ({ grants: admission.grantList() }),
    'install-script': () => {
      if (!installScript) throw new BridgeAdminError('unavailable', 'this bridge is not running from its bundle')
      return { script: installScript() }
    },
    'revoke-invite': ({ id, exp }) => admission.revokeInvite(id, exp)
  }
  return (request) => {
    const operation = typeof request.op === 'string' && Object.prototype.hasOwnProperty.call(operations, request.op) ? operations[request.op] : undefined
    if (!operation) return { ok: false, error: 'unknown-op', message: `unknown operation ${JSON.stringify(request.op)}` }
    try {
      return { ok: true, ...operation(request) }
    } catch (error) {
      if (error instanceof BridgeAdminError) return { ok: false, error: error.code, message: error.message }
      return { ok: false, error: 'internal', message: error instanceof Error ? error.message : String(error) }
    }
  }
}

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new BridgeAdminError('invalid', `${name} is required`)
  return value
}

// Only a refused connection proves a socket left behind by a bridge that is gone; anything else
// (a live bridge, a timeout, a file that is not a socket) leaves it alone.
async function clearStale(file: string): Promise<void> {
  let socket = false
  try {
    socket = lstatSync(file).isSocket()
  } catch {
    return
  }
  if (!socket) throw new Error(`${file} exists and is not a socket`)
  const probe = await new Promise<'live' | 'refused' | 'unknown'>((resolve) => {
    const client = connect(file)
    const timer = setTimeout(() => {
      client.destroy()
      resolve('unknown')
    }, 1_000)
    client.once('connect', () => {
      clearTimeout(timer)
      client.destroy()
      resolve('live')
    })
    client.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer)
      resolve(error.code === 'ECONNREFUSED' ? 'refused' : 'unknown')
    })
  })
  if (probe === 'live') throw new Error(`another bridge is already listening on ${file}`)
  if (probe === 'unknown') throw new Error(`cannot tell whether ${file} is still in use`)
  unlinkSync(file)
}

// /etc/group's id for `name`, so the socket can be handed to the group the install script made.
function groupId(name: string): number | null {
  try {
    for (const line of readFileSync('/etc/group', 'utf8').split('\n')) {
      const [group, , id] = line.split(':')
      if (group === name && id && /^\d+$/.test(id)) return Number(id)
    }
  } catch {
    // No such file: no such group.
  }
  return null
}

export type AdminListener = { close(): Promise<void> }

export async function serveBridgeAdmin(file: string, handle: (request: AdminRequest) => AdminAnswer, group?: string): Promise<AdminListener> {
  const unix = process.platform !== 'win32'
  if (unix) await clearStale(file)
  const open = new Set<Socket>()
  const server = createServer((socket) => {
    open.add(socket)
    socket.on('close', () => open.delete(socket))
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('error', () => socket.destroy())
    socket.on('data', (chunk: string) => {
      buffer += chunk
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (line) socket.write(`${JSON.stringify(answer(line, handle))}\n`)
      }
      if (buffer.length > MAX_LINE) socket.destroy()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(file, () => resolve())
  })
  if (unix) {
    chmodSync(file, 0o660)
    const gid = group ? groupId(group) : null
    if (group && gid === null) console.error(`[antumi-bridge] no group ${group}: the admin socket is root's alone`)
    if (gid !== null && process.getuid) chownSync(file, process.getuid(), gid)
  }
  return {
    close: () => new Promise((resolve) => {
      // A client left connected would hold the bridge's shutdown up.
      for (const socket of open) socket.destroy()
      server.close(() => resolve())
    })
  }
}

function answer(line: string, handle: (request: AdminRequest) => AdminAnswer): AdminAnswer {
  let request: unknown
  try {
    request = JSON.parse(line)
  } catch {
    return { ok: false, error: 'bad-request', message: 'a request is one JSON object per line' }
  }
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    return { ok: false, error: 'bad-request', message: 'a request is one JSON object per line' }
  }
  return handle(Object.fromEntries(Object.entries(request)))
}

// ----- The command line's side -----

export function adminRequest(file: string, request: AdminRequest): Promise<AdminAnswer> {
  return new Promise((resolve, reject) => {
    const socket = connect(file)
    let buffer = ''
    socket.setEncoding('utf8')
    socket.once('error', reject)
    socket.once('connect', () => socket.write(`${JSON.stringify(request)}\n`))
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end < 0) return
      socket.end()
      const value: unknown = JSON.parse(buffer.slice(0, end))
      if (typeof value !== 'object' || value === null) return reject(new Error('the bridge sent something unreadable'))
      const fields = Object.fromEntries(Object.entries(value))
      if (fields.ok === true) resolve({ ...fields, ok: true })
      else resolve({ ok: false, error: String(fields.error), message: String(fields.message) })
    })
  })
}

const VALUE_FLAGS = new Set(['port', 'data', 'admin', 'admin-group', 'rate', 'monthly', 'slow', 'reset-day', 'phones', 'name', 'pass', 'exp', 'node'])
// Flags that may be given more than once; `flags` keeps the last.
const LIST_FLAGS = new Set(['node'])

export type BridgeArgs = { positionals: string[]; flags: Record<string, string | true>; lists?: Record<string, string[]> }

export function parseBridgeArgs(argv: string[]): BridgeArgs {
  const positionals: string[] = []
  const flags: Record<string, string | true> = {}
  const lists: Record<string, string[]> = {}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }
    const name = arg.slice(2)
    const value = argv[index + 1]
    if (VALUE_FLAGS.has(name) && value !== undefined) {
      flags[name] = value
      if (LIST_FLAGS.has(name)) lists[name] = [...(lists[name] ?? []), value]
      index++
    } else {
      flags[name] = true
    }
  }
  return { positionals, flags, lists }
}

export const BRIDGE_USAGE = `Usage: antumi-bridge <command> [arguments]

  status                          the bridge at a glance
  mode [open|token|code]          show or set who may join: open = any computer; token = only
                                  computers with an invitation or a pass from a trusted issuer;
                                  code = those with the shared code too
  code                            whether a shared code is set
  code generate                   make a code for your own computers (shown this once)
  code set <code> | code clear    set your own code (16-128 of A-Z a-z 0-9 - _), or remove it
  address [<host:port>|--clear]   show or set the address invitations and the code carry
  revoke-invite <id> --exp MS     stop an invitation not used yet from working (MS: when it runs out)
  list [--removed]                computers on this bridge
  rename <name|id> <new name>     rename a computer
  remove <name|id>                cut a computer off for good
  limit <name|id> [--rate R] [--monthly S]
  limit --default [--rate R] [--monthly S] [--slow R]
                                  a computer's limits, or every computer's default
  cap [--monthly S] [--reset-day D] [--rate R] [--phones N]
                                  the whole bridge's monthly allowance, speed and phones at once
  issuer                          issuers whose passes (and invitations, where allowed) let computers in
  issuer add <key> [--name N] [--invites|--no-invites]
                                  trust an issuer's public key (43 characters); --invites lets its
                                  invitations in too, --no-invites takes that away again
  issuer remove <key|name>        stop trusting it, cutting off the computers it let in
  grant <name|id> --pass P --exp MS --node host:port [--node ...]
  grant <name|id> --clear         hand a computer a pass and other bridges to use it at, or withdraw it
  grants                          computers holding a grant
  install-script                  the script that installs this same bridge on another server

Rates: 1mbps, 500kbps (bits a second) or 200KB/s (bytes); sizes: 50GB, 1TB, 500MB. "off" for no
limit; "default" to go back to the default. The bridge drains at 90% of its monthly allowance,
taking no new phones until the day of the month it resets on (1-28, UTC).

Add --json to any command for the bridge's answer as it is, and --admin <path> to use another
admin socket. Without a command, the bridge itself runs: --port 7830 --data <dir>.`

// The request a command line makes, or a usage error.
export function cliRequest({ positionals, flags, lists }: BridgeArgs): AdminRequest | string {
  const [command, first, second] = positionals
  switch (command) {
    case 'status':
    case 'grants':
    case 'install-script':
      return { op: command }
    case 'grant': {
      if (!first) return 'grant needs a name or id'
      if (flags.clear) return { op: 'grant', target: first, clear: true }
      const exp = typeof flags.exp === 'string' ? Number(flags.exp) : NaN
      const nodes = lists?.node ?? []
      if (typeof flags.pass !== 'string' || !Number.isSafeInteger(exp) || !nodes.length) return 'grant needs --pass, --exp (ms) and at least one --node'
      return { op: 'grant', target: first, pass: flags.pass, exp, nodes: nodes.map((address) => ({ address })) }
    }
    case 'issuer': {
      if (first === undefined) return { op: 'issuer' }
      const usage = 'issuer add <key> [--name N] [--invites|--no-invites], or issuer remove <key|name>'
      if (!second || (first !== 'add' && first !== 'remove')) return usage
      if (first === 'remove') return { op: 'issuer', remove: second }
      if (flags.invites && flags['no-invites']) return usage
      const invites = flags.invites ? { invites: true } : flags['no-invites'] ? { invites: false } : {}
      return { op: 'issuer', add: second, ...(typeof flags.name === 'string' ? { name: flags.name } : {}), ...invites }
    }
    case 'mode':
      return first === undefined ? { op: 'mode' } : { op: 'mode', mode: first }
    case 'code':
      if (first === undefined) return { op: 'code' }
      if (first === 'generate') return { op: 'code', generate: true }
      if (first === 'clear') return { op: 'code', clear: true }
      return first === 'set' && second ? { op: 'code', set: second } : 'code generate, code set <code> or code clear'
    case 'address':
      return flags.clear ? { op: 'address', address: null } : first === undefined ? { op: 'address' } : { op: 'address', address: first }
    case 'revoke-invite': {
      const exp = typeof flags.exp === 'string' ? Number(flags.exp) : NaN
      return first && Number.isSafeInteger(exp) ? { op: 'revoke-invite', id: first, exp } : 'revoke-invite needs an invitation id and --exp (ms)'
    }
    case 'list':
      return { op: 'list', ...(flags.removed ? { removed: true } : {}) }
    case 'remove':
      return first ? { op: command, target: first } : `${command} needs a name or id`
    case 'rename':
      return first && second ? { op: 'rename', target: first, label: second } : 'rename needs a name or id, and the new name'
    case 'limit': {
      if (!first && !flags.default) return 'limit needs a name or id, or --default'
      if (!flags.default && flags.slow !== undefined) return '--slow is one rate for every computer: set it with limit --default --slow'
      const request: AdminRequest = flags.default ? { op: 'limit', default: true } : { op: 'limit', target: first }
      for (const [flag, name, parse] of [['rate', 'rate', parseRate], ['monthly', 'monthly', parseSize], ['slow', 'slowRate', parseRate]] as const) {
        const value = flags[flag]
        if (value === undefined) continue
        const parsed = typeof value === 'string' ? parse(value) : undefined
        if (parsed === undefined) return `--${flag} takes ${parse === parseSize ? 'a size like 50GB' : 'a rate like 1mbps'}, off or default`
        request[name] = parsed
      }
      return request
    }
    case 'cap': {
      const request: AdminRequest = { op: 'cap' }
      for (const [flag, name, parse] of [['monthly', 'monthly', parseSize], ['rate', 'rate', parseRate]] as const) {
        const value = flags[flag]
        if (value === undefined) continue
        const parsed = typeof value === 'string' ? parse(value) : undefined
        if (parsed === undefined) return `--${flag} takes ${parse === parseSize ? 'a size like 1TB' : 'a rate like 100mbps'} or off`
        request[name] = parsed
      }
      if (flags['reset-day'] !== undefined) request.resetDay = Number(flags['reset-day'])
      const phones = flags.phones
      if (phones !== undefined) {
        const named = typeof phones === 'string' ? special(phones.toLowerCase()) : undefined
        const count = named !== undefined ? named : typeof phones === 'string' && /^\d{1,7}$/.test(phones) ? Number(phones) : undefined
        if (count === undefined || count === 0 && named === undefined) return '--phones takes a number like 500, off or default'
        request.phones = count
      }
      return request
    }
    default:
      return `unknown command ${command ?? ''}`.trim()
  }
}

export async function runBridgeCli(args: BridgeArgs, file: string, print = (line: string) => console.log(line), fail = (line: string) => console.error(line)): Promise<number> {
  const request = cliRequest(args)
  if (typeof request === 'string') {
    fail(`${request}\n\n${BRIDGE_USAGE}`)
    return 64
  }
  let answer: AdminAnswer
  try {
    answer = await adminRequest(file, request)
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
    fail(code === 'ENOENT' || code === 'ECONNREFUSED'
      ? `The bridge is not running, or not with its admin socket at ${file}.`
      : code === 'EACCES' ? `No permission to open ${file}: run as root or as a member of the bridge's admin group.`
        : `Could not reach the bridge at ${file}: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  }
  if (args.flags.json) {
    print(JSON.stringify(answer, null, 2))
    return answer.ok ? 0 : 1
  }
  if (!answer.ok) {
    fail(`error: ${answer.message}`)
    return 1
  }
  for (const line of formatAnswer(String(request.op), answer)) print(line)
  return 0
}

// ----- Formatting, for people -----

const SIZE_UNITS: Record<string, number> = { '': 1, b: 1, k: 1e3, kb: 1e3, m: 1e6, mb: 1e6, g: 1e9, gb: 1e9, t: 1e12, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 }

// "off" is no limit (0), "default" clears the setting (null).
function special(value: string): number | null | undefined {
  if (value === 'off' || value === 'none' || value === 'unlimited') return 0
  if (value === 'default') return null
  return undefined
}

export function parseSize(value: string): number | null | undefined {
  const named = special(value.toLowerCase())
  if (named !== undefined) return named
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(value)
  const unit = match ? SIZE_UNITS[match[2]!.toLowerCase()] : undefined
  return match && unit ? Math.round(Number(match[1]) * unit) : undefined
}

// Bits a second (kbps, mbps, gbps) or bytes (B/s, KB/s, MB/s); a bare number is bytes a second.
export function parseRate(value: string): number | null | undefined {
  const named = special(value.toLowerCase())
  if (named !== undefined) return named
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*?)(\/s|ps)?$/i.exec(value)
  if (!match) return undefined
  const prefix = match[2]!.toLowerCase()
  if (match[3]?.toLowerCase() === 'ps') {
    const bits = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9 }[prefix]
    return bits ? Math.round((Number(match[1]) * bits) / 8) : undefined
  }
  if (!match[3] && prefix) return undefined
  const unit = SIZE_UNITS[prefix]
  return unit ? Math.round(Number(match[1]) * unit) : undefined
}

export function formatBytes(bytes: unknown): string {
  const value = num(bytes)
  for (const [unit, size] of [['TB', 1e12], ['GB', 1e9], ['MB', 1e6], ['kB', 1e3]] as const) {
    if (value >= size) return `${(value / size).toFixed(value >= size * 100 ? 0 : 1)} ${unit}`
  }
  return `${value} B`
}

// In bits a second, as connection speeds are given.
export function formatRate(bytesPerSecond: unknown): string {
  const bits = num(bytesPerSecond) * 8
  if (!bits) return 'unlimited'
  for (const [unit, size] of [['Gbps', 1e9], ['Mbps', 1e6], ['kbps', 1e3]] as const) {
    if (bits >= size) return `${Number((bits / size).toFixed(1))} ${unit}`
  }
  return `${bits} bps`
}

function setting(value: unknown, format: (value: unknown) => string, unset = 'default'): string {
  if (value === null || value === undefined) return unset
  return value === 0 ? 'off' : format(value)
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {}
}

function num(value: unknown): number {
  return typeof value === 'number' ? value : 0
}

export function formatTime(ms: unknown): string {
  if (typeof ms !== 'number') return '-'
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
}

export function table(rows: string[][]): string[] {
  const widths = rows[0]?.map((_, column) => Math.max(...rows.map((row) => (row[column] ?? '').length))) ?? []
  return rows.map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0))).join('  '))
}

function formatCap(cap: Record<string, unknown>, draining: boolean): string[] {
  const monthly = typeof cap.monthly === 'number' && cap.monthly > 0 ? cap.monthly : 0
  return [
    `bridge:    ${formatBytes(cap.used)}${monthly ? ` of ${formatBytes(monthly)} (${Math.floor((num(cap.used) * 100) / monthly)}%)` : ''} since ${formatTime(cap.since)}, resets ${formatTime(cap.until)} UTC`,
    `speed:     ${formatRate(cap.rate)} for the whole bridge`,
    ...(draining ? ['draining:  yes, no new phones until the reset'] : [])
  ]
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is object => typeof entry === 'object' && entry !== null).map((entry) => Object.fromEntries(Object.entries(entry)))
}

function formatAnswer(op: string, answer: Record<string, unknown>): string[] {
  const get = (name: string) => answer[name]
  switch (op) {
    case 'status': {
      const limits = object(object(get('limits')).defaults)
      return [
        `mode:      ${String(get('mode'))}`,
        ...(get('code') === true ? ['code:      set'] : []),
        `address:   ${typeof get('address') === 'string' ? String(get('address')) : '(not set)'}`,
        `computers: ${num(get('computers'))} (${num(get('online'))} online, ${num(get('removed'))} removed)`,
        `phones:    ${num(get('streams'))} connected, ${num(object(get('cap')).phones) ? `${num(object(get('cap')).phones)} at most` : 'no limit'}`,
        ...(num(get('issuers')) ? [`issuers:   ${num(get('issuers'))} trusted`] : []),
        `each:      ${formatRate(limits.rate)}, ${setting(limits.monthly, formatBytes, 'off')} a month, then ${formatRate(limits.slowRate)}`,
        ...formatCap(object(get('cap')), get('draining') === true)
      ]
    }
    case 'cap': {
      const phones = num(object(get('cap')).phones)
      return [...formatCap(object(get('cap')), get('draining') === true), `phones:    ${phones ? `${phones} at once at most` : 'no limit'}`]
    }
    case 'mode':
      return [`mode: ${String(get('mode'))}`]
    case 'address':
      return [`address: ${typeof get('address') === 'string' ? String(get('address')) : '(not set)'}`]
    case 'code': {
      const code = get('code')
      if (typeof code !== 'string') return [`code: ${get('set') === true ? 'set' : 'not set'}`]
      const join = get('join')
      return [
        typeof join === 'string' ? join : code,
        `shown this once: the bridge keeps only a hash of it. Paste ${typeof join === 'string' ? 'the whole string' : `host:port#code.${code}`} into step 2 of the bridge settings on each of your computers.`,
        ...(typeof join === 'string' ? [] : ['(set the address computers reach this bridge at with `antumi-bridge address <host:port>` to get the whole string next time)']),
        '`antumi-bridge mode code` makes it required to join; computers already in stay in.'
      ]
    }
    case 'list': {
      const rows = records(get('computers')).map((entry) => [
        typeof entry.label === 'string' ? entry.label : '-',
        String(entry.id),
        entry.removed ? 'removed' : entry.online ? 'online' : 'offline',
        formatTime(entry.seenAt),
        String(num(entry.streams)),
        formatBytes(object(entry.usage).bytes),
        `${formatRate(entry.rate)}${entry.slowed ? ' (slowed)' : ''}`,
        setting(object(entry.limit).monthly, formatBytes)
      ])
      return rows.length ? table([['NAME', 'ID', 'STATE', 'LAST SEEN (UTC)', 'PHONES', 'THIS PERIOD', 'RATE', 'MONTHLY'], ...rows]) : ['No computers.']
    }
    case 'limit': {
      if (answer.defaults) {
        const defaults = object(get('defaults'))
        return [`each computer: ${formatRate(defaults.rate)}, ${setting(defaults.monthly, formatBytes, 'off')} a month, then ${formatRate(defaults.slowRate)}`]
      }
      const limit = object(get('limit'))
      return [
        `${typeof get('label') === 'string' ? String(get('label')) : String(get('id'))}: rate ${setting(limit.rate, formatRate)}, monthly ${setting(limit.monthly, formatBytes)}`,
        `now ${formatRate(get('rate'))}${get('slowed') ? ' (slowed: over its monthly allowance)' : ''}, ${formatBytes(object(get('usage')).bytes)} this period`
      ]
    }
    case 'remove':
      return [`Removed ${typeof get('label') === 'string' ? `${String(get('label'))} (${String(get('id'))})` : String(get('id'))}.`]
    case 'rename':
      return [`${String(get('id'))} is now ${String(get('label'))}.`]
    case 'revoke-invite':
      return [`Revoked invitation ${String(get('id'))}.`]
    case 'grant':
      return [typeof get('exp') === 'number' ? `Granted ${String(get('id'))} until ${formatTime(get('exp'))} UTC.` : `Withdrew the grant of ${String(get('id'))}.`]
    case 'grants': {
      const rows = records(get('grants')).map((entry) => [String(entry.id), formatTime(entry.exp), String(num(entry.nodes))])
      return rows.length ? table([['ID', 'EXPIRES (UTC)', 'NODES'], ...rows]) : ['No grants.']
    }
    case 'install-script':
      return [String(get('script')).trimEnd()]
    case 'issuer': {
      const rows = records(get('issuers')).map((entry) => [String(entry.key), typeof entry.name === 'string' ? entry.name : '-', entry.invites === true ? 'yes' : 'no'])
      return rows.length ? table([['KEY', 'NAME', 'INVITES'], ...rows]) : ['No issuers.']
    }
    default:
      return [JSON.stringify(answer)]
  }
}
