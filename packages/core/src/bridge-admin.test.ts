import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { BridgeAdmission } from './bridge-admission'
import { adminRequest, bridgeAdminHandler, parseBridgeArgs, runBridgeCli, serveBridgeAdmin } from './bridge-admin'
import { BRIDGE_CLOSE, bridgePhoneUrl } from './bridge-protocol'
import { BridgeServer } from './bridge-server'
import { until } from './fake-connection'
import { bridgeIdentity, signedHello } from './fake-bridge-computer'
import { signInvitation, signPass } from './bridge-pass'

describe.skipIf(process.platform === 'win32')('the bridge\'s admin socket', () => {
  const stops: (() => unknown)[] = []
  afterEach(async () => {
    for (const stop of stops.splice(0).reverse()) await stop()
  })

  async function admin(installScript?: () => string) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-bridge-'))
    stops.push(() => rmSync(dir, { recursive: true, force: true }))
    const server = new BridgeServer({ port: 0, host: '127.0.0.1', admission: new BridgeAdmission() })
    const address = `127.0.0.1:${await server.start()}`
    stops.push(() => server.stop())
    const file = path.join(dir, 'admin.sock')
    const listener = await serveBridgeAdmin(file, bridgeAdminHandler(server, installScript))
    stops.push(() => listener.close())
    const ask = (request: Record<string, unknown>) => adminRequest(file, request)
    const cli = async (...argv: string[]) => {
      const out: string[] = []
      const code = await runBridgeCli(parseBridgeArgs(argv), file, (line) => out.push(line), (line) => out.push(line))
      return { code, out: out.join('\n') }
    }
    return { file, server, address, ask, cli }
  }

  it('is open to its owner and group only', async () => {
    const { file } = await admin()
    expect(statSync(file).mode & 0o777).toBe(0o660)
  })

  it('switches mode and address, and revokes invitations not used yet but not one a computer joined with', async () => {
    const { ask, cli, address } = await admin()
    expect(await ask({ op: 'mode' })).toEqual({ ok: true, mode: 'open' })
    expect(await ask({ op: 'mode', mode: 'token' })).toEqual({ ok: true, mode: 'token' })
    expect(await ask({ op: 'mode', mode: 'closed' })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await ask({ op: 'address', address: 'not an address' })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await ask({ op: 'address', address })).toEqual({ ok: true, address })
    expect(await ask({ op: 'address', address: null })).toEqual({ ok: true, address: null })
    const issuer = bridgeIdentity()
    expect(await ask({ op: 'issuer', add: issuer.key, invites: 'yes' })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await ask({ op: 'issuer', add: issuer.key, invites: true })).toEqual({ ok: true, issuers: [{ key: issuer.key, invites: true }] })
    const exp = Date.now() + 86_400_000
    expect(await ask({ op: 'revoke-invite', id: 'Invitation_2', exp })).toEqual({ ok: true, id: 'Invitation_2' })
    expect(await ask({ op: 'revoke-invite', id: 'short', exp })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await ask({ op: 'revoke-invite', id: 'Invitation_3', exp: Date.now() + 31 * 86_400_000 })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await cli('revoke-invite', 'Invitation_3', '--exp', String(exp))).toEqual({ code: 0, out: 'Revoked invitation Invitation_3.' })
    expect((await cli('revoke-invite', 'Invitation_3')).code).toBe(64)
    const seconds = Math.floor(Date.now() / 1000)
    const invite = (id: string) => signInvitation({ id, name: 'alice', iat: seconds, exp: seconds + 86_400 }, issuer.privateKey)
    expect((await signedHello(address, bridgeIdentity(), { token: invite('Invitation_2') })).closed).toEqual(BRIDGE_CLOSE.tokenInvalid)
    const who = bridgeIdentity()
    const control = await signedHello(address, who, { token: invite('Invitation_1') })
    stops.push(() => control.socket.close())
    expect(await ask({ op: 'list' })).toMatchObject({ ok: true, computers: [{ id: who.id, label: 'alice', source: 'token', invite: 'Invitation_1' }] })
    expect(await ask({ op: 'revoke-invite', id: 'Invitation_1', exp })).toMatchObject({ ok: false, error: 'conflict', message: expect.stringContaining(`alice (${who.id})`) })
    const status = await ask({ op: 'status' })
    expect(status).toMatchObject({ ok: true, version: 2, mode: 'token', address: null, computers: 1, online: 1, removed: 0, streams: 0, issuers: 1 })
  })

  it('makes, sets and clears a shared code, shown once, and lets computers join with it in code mode', async () => {
    const { ask, cli, address } = await admin()
    expect(await ask({ op: 'code' })).toEqual({ ok: true, set: false })
    expect(await cli('code')).toEqual({ code: 0, out: 'code: not set' })
    expect(await ask({ op: 'mode', mode: 'code' })).toEqual({ ok: false, error: 'invalid', message: 'set a code first: antumi-bridge code generate, or code set <code>' })
    expect(await ask({ op: 'code', set: 'short' })).toMatchObject({ ok: false, error: 'invalid' })
    const bare = await cli('code', 'generate')
    const [code = '', ...hints] = bare.out.split('\n')
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(hints).toEqual([
      `shown this once: the bridge keeps only a hash of it. Paste host:port#code.${code} into step 2 of the bridge settings on each of your computers.`,
      '(set the address computers reach this bridge at with `antumi-bridge address <host:port>` to get the whole string next time)',
      '`antumi-bridge mode code` makes it required to join; computers already in stay in.'
    ])
    await ask({ op: 'address', address })
    const generated = await ask({ op: 'code', generate: true })
    if (!generated.ok) throw new Error(generated.message)
    expect(generated).toEqual({ ok: true, set: true, code: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), join: `${address}#code.${String(generated.code)}` })
    expect((await cli('code', 'generate')).out.split('\n')[0]).toMatch(new RegExp(`^${address.replace(/\./g, '\\.')}#code\\.[A-Za-z0-9_-]{43}$`))
    expect(await cli('code', 'set', 'My_own_code-0123456789')).toEqual({ code: 0, out: 'code: set' })
    expect(await cli('mode', 'code')).toEqual({ code: 0, out: 'mode: code' })
    expect(await cli('code', 'clear')).toEqual({ code: 1, out: 'error: the bridge is in code mode: switch to open or token mode first' })
    expect((await cli('code', 'drop')).code).toBe(64)
    const status = await cli('status')
    expect(status.out.split('\n').slice(0, 3)).toEqual(['mode:      code', 'code:      set', `address:   ${address}`])
    expect(await ask({ op: 'status' })).toMatchObject({ ok: true, mode: 'code', code: true })
    const who = bridgeIdentity()
    const control = await signedHello(address, who, { code: 'My_own_code-0123456789' })
    stops.push(() => control.socket.close())
    expect(await ask({ op: 'list' })).toMatchObject({ ok: true, computers: [{ id: who.id, label: null, source: 'code' }] })
    expect(await ask({ op: 'rename', target: who.id, label: 'desk' })).toEqual({ ok: true, id: who.id, label: 'desk' })
    await cli('mode', 'token')
    expect(await cli('code', 'clear')).toEqual({ code: 0, out: 'code: not set' })
    expect((await cli('status')).out.split('\n')[1]).toBe(`address:   ${address}`)
  })

  it('lists, renames and removes computers, cutting a removed one off at once and for good', async () => {
    const { ask, address, server } = await admin()
    const who = bridgeIdentity()
    const control = await signedHello(address, who)
    const closed = new Promise<{ code: number; reason: string }>((resolve) => control.socket.on('close', (code, reason) => resolve({ code, reason: reason.toString() })))
    control.socket.on('message', (data) => {
      const message = JSON.parse(data.toString())
      if (message.type === 'incoming') void signedHello(address, who, { stream: message.stream })
    })
    const phone = new WebSocket(bridgePhoneUrl(address, who.id))
    const phoneClosed = new Promise<number>((resolve) => phone.on('close', (code) => resolve(code)))
    await until(() => (server.streamCount(who.id) === 1 ? true : undefined))
    const listed = await ask({ op: 'list' })
    expect(listed).toEqual({ ok: true, computers: [{
      id: who.id, label: null, key: who.key, source: 'open', version: 2, online: true, streams: 1,
      seenAt: expect.any(Number), addedAt: expect.any(Number), removed: null,
      usage: { since: expect.any(Number), bytes: 0 }, limit: { rate: null, monthly: null }, rate: 0, slowed: false
    }] })
    expect(await ask({ op: 'rename', target: who.id, label: 'laptop' })).toEqual({ ok: true, id: who.id, label: 'laptop' })
    expect(await ask({ op: 'remove', target: 'nobody' })).toMatchObject({ ok: false, error: 'not-found' })
    expect(await ask({ op: 'remove', target: 'laptop' })).toEqual({ ok: true, id: who.id, label: 'laptop' })
    expect(await closed).toEqual(BRIDGE_CLOSE.removed)
    expect(await phoneClosed).toBe(BRIDGE_CLOSE.removed.code)
    expect((await signedHello(address, who)).closed).toEqual(BRIDGE_CLOSE.removed)
    expect(await ask({ op: 'list' })).toEqual({ ok: true, computers: [] })
    expect(await ask({ op: 'list', removed: true })).toMatchObject({ ok: true, computers: [{ id: who.id, removed: expect.any(Number) }] })
  })

  it('trusts issuers, lists the computers their passes let in, and cuts them off when one is removed', async () => {
    const { ask, cli, address } = await admin()
    const issuer = bridgeIdentity()
    expect(await ask({ op: 'issuer' })).toEqual({ ok: true, issuers: [] })
    expect(await ask({ op: 'issuer', add: 'short' })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await cli('issuer', 'add', issuer.key, '--name', 'owner')).toEqual({ code: 0, out: expect.stringMatching(new RegExp(`^KEY +NAME +INVITES\n${issuer.key}  owner  no$`)) })
    expect((await cli('issuer', 'add', issuer.key, '--invites')).out).toMatch(new RegExp(`\n${issuer.key}  owner  yes$`))
    expect(await ask({ op: 'issuer' })).toEqual({ ok: true, issuers: [{ key: issuer.key, name: 'owner', invites: true }] })
    expect((await cli('issuer', 'add', issuer.key, '--no-invites')).out).toMatch(new RegExp(`\n${issuer.key}  owner  no$`))
    expect((await cli('issuer', 'add', issuer.key, '--invites', '--no-invites')).code).toBe(64)
    expect(await ask({ op: 'status' })).toMatchObject({ ok: true, issuers: 1 })
    const who = bridgeIdentity()
    const seconds = Math.floor(Date.now() / 1000)
    const control = await signedHello(address, who, { pass: signPass({ key: who.key, name: 'u-abcdef', iat: seconds, exp: seconds + 3600 }, issuer.privateKey) })
    const closed = new Promise<number>((resolve) => control.socket.on('close', (code) => resolve(code)))
    expect(await ask({ op: 'list' })).toMatchObject({ ok: true, computers: [{ id: who.id, label: 'u-abcdef', source: 'pass', passExp: (seconds + 3600) * 1000, issuer: issuer.key }] })
    expect(await cli('issuer', 'remove', 'nobody')).toEqual({ code: 1, out: 'error: no issuer "nobody"' })
    expect((await cli('issuer', 'drop', 'owner')).code).toBe(64)
    expect(await cli('issuer', 'remove', 'owner')).toEqual({ code: 0, out: 'No issuers.' })
    expect(await closed).toBe(BRIDGE_CLOSE.passInvalid.code)
  })

  it('hands out the script that installs this same bridge, when it runs from its bundle', async () => {
    const bundled = await admin(() => "bash <<'ANTUMI_BRIDGE'\necho hi\nANTUMI_BRIDGE\n")
    expect(await bundled.ask({ op: 'install-script' })).toEqual({ ok: true, script: "bash <<'ANTUMI_BRIDGE'\necho hi\nANTUMI_BRIDGE\n" })
    expect(await bundled.cli('install-script')).toEqual({ code: 0, out: "bash <<'ANTUMI_BRIDGE'\necho hi\nANTUMI_BRIDGE" })
    const fromSource = await admin()
    expect(await fromSource.ask({ op: 'install-script' })).toMatchObject({ ok: false, error: 'unavailable' })
  })

  it('grants a computer a pass and nodes, lists grants without their passes, and withdraws one', async () => {
    const { ask, cli, address } = await admin()
    const who = bridgeIdentity()
    const control = await signedHello(address, who)
    stops.push(() => control.socket.close())
    await ask({ op: 'rename', target: who.id, label: 'laptop' })
    const exp = Date.now() + 3_600_000
    expect(await ask({ op: 'grant', target: 'nobody', pass: 'p.s', exp, nodes: [{ address: 'a.example' }] })).toMatchObject({ ok: false, error: 'not-found' })
    expect(await ask({ op: 'grant', target: 'laptop', pass: 'p.s', exp, nodes: [{ address: 'not an address' }] })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await cli('grant', 'laptop', '--pass', 'p.s', '--exp', String(exp), '--node', 'a.example:7830', '--node', 'b.example')).toEqual({
      code: 0, out: expect.stringMatching(new RegExp(`^Granted ${who.id} until .* UTC\\.$`))
    })
    await until(() => control.messages[1])
    expect(control.messages[1]).toEqual({ type: 'grant', pass: 'p.s', exp, nodes: [{ address: 'a.example:7830' }, { address: 'b.example' }] })
    expect(await ask({ op: 'grants' })).toEqual({ ok: true, grants: [{ id: who.id, exp, nodes: 2 }] })
    expect((await cli('grants')).out).toMatch(new RegExp(`^ID +EXPIRES \\(UTC\\) +NODES\n${who.id} +.* +2$`))
    expect((await cli('grant', 'laptop', '--pass', 'p.s')).code).toBe(64)
    expect(await cli('grant', 'laptop', '--clear')).toEqual({ code: 0, out: `Withdrew the grant of ${who.id}.` })
    await until(() => control.messages[2])
    expect(control.messages[2]).toEqual({ type: 'grant', nodes: [] })
    expect(await cli('grants')).toEqual({ code: 0, out: 'No grants.' })
  })

  it('answers each line of a connection, and says what it did not understand', async () => {
    const { ask } = await admin()
    expect(await ask({ op: 'launch' })).toMatchObject({ ok: false, error: 'unknown-op' })
    expect(await ask({ op: 'remove' })).toMatchObject({ ok: false, error: 'invalid' })
  })

  it('prints answers for people, and fails with a code a script can see', async () => {
    const { cli, address } = await admin()
    expect(await cli('mode', 'token')).toEqual({ code: 0, out: 'mode: token' })
    const issuer = bridgeIdentity()
    await cli('issuer', 'add', issuer.key, '--invites')
    const seconds = Math.floor(Date.now() / 1000)
    const token = signInvitation({ id: 'Invitation_1', name: 'carol', iat: seconds, exp: seconds + 3 * 86_400 }, issuer.privateKey)
    const who = bridgeIdentity()
    const control = await signedHello(address, who, { token })
    stops.push(() => control.socket.close())
    const listed = await cli('list')
    expect(listed.out.split('\n')[0]).toMatch(/^NAME +ID +STATE +LAST SEEN \(UTC\) +PHONES +THIS PERIOD +RATE +MONTHLY$/)
    // Invited computers get 1 Mbps unless the owner says otherwise.
    expect(listed.out.split('\n')[1]).toMatch(new RegExp(`^carol +${who.id} +online +\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d +0 +0 B +1 Mbps +default$`))
    expect(await cli('limit', 'carol', '--rate', '2mbps', '--monthly', '50GB')).toMatchObject({ code: 0, out: expect.stringMatching(/^carol: rate 2 Mbps, monthly 50.0 GB\nnow 2 Mbps, 0 B this period$/) })
    expect((await cli('limit', 'carol', '--rate', 'fast')).code).toBe(64)
    expect(await cli('limit', 'carol', '--slow', '50kbps')).toMatchObject({ code: 64, out: expect.stringContaining('--default --slow') })
    expect((await cli('cap', '--monthly', '1TB', '--reset-day', '5')).out).toMatch(/^bridge: +0 B of 1.0 TB \(0%\) since .*, resets .* UTC\nspeed: +unlimited for the whole bridge\nphones: +2048 at once at most$/)
    expect((await cli('cap', '--phones', '300')).out).toMatch(/\nphones: +300 at once at most$/)
    expect((await cli('status')).out).toMatch(/\nphones: +0 connected, 300 at most\n/)
    expect((await cli('cap', '--phones', 'off')).out).toMatch(/\nphones: +no limit$/)
    expect((await cli('cap', '--phones', 'default')).out).toMatch(/\nphones: +2048 at once at most$/)
    expect((await cli('cap', '--phones', 'many')).code).toBe(64)
    expect(await cli('remove', 'nobody')).toEqual({ code: 1, out: 'error: no computer "nobody"' })
    expect((await cli('invite')).code).toBe(64)
    const json = await cli('status', '--json')
    expect(JSON.parse(json.out)).toMatchObject({ ok: true, mode: 'token', computers: 1, online: 1 })
  })

  it('says when the bridge is not running', async () => {
    const out: string[] = []
    const code = await runBridgeCli(parseBridgeArgs(['list']), path.join(os.tmpdir(), 'antumi-no-bridge.sock'), () => {}, (line) => out.push(line))
    expect(code).toBe(2)
    expect(out[0]).toMatch(/not running/)
  })

  it('replaces a socket only a bridge that is gone left behind, and never a live one or a file', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'antumi-bridge-'))
    stops.push(() => rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'admin.sock')
    const handle = () => ({ ok: true as const })
    // A process killed while listening leaves its socket file.
    const child = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(file)}, () => console.log('up'))`])
    await new Promise((resolve) => child.stdout.once('data', resolve))
    await expect(serveBridgeAdmin(file, handle)).rejects.toThrow(/already listening/)
    child.kill('SIGKILL')
    await new Promise((resolve) => child.once('exit', resolve))
    expect(existsSync(file)).toBe(true)
    const listener = await serveBridgeAdmin(file, handle)
    expect(await adminRequest(file, { op: 'anything' })).toEqual({ ok: true })
    await listener.close()
    const plain = path.join(dir, 'plain')
    writeFileSync(plain, '')
    await expect(serveBridgeAdmin(plain, handle)).rejects.toThrow(/not a socket/)
  })

  it('sets each computer\'s limits, the defaults and the whole bridge\'s cap, in bytes', async () => {
    const { ask, address } = await admin()
    const who = bridgeIdentity()
    const control = await signedHello(address, who)
    stops.push(() => control.socket.close())
    expect(await ask({ op: 'limit', target: who.id, rate: 50_000, monthly: 1_000_000 })).toMatchObject({
      ok: true, id: who.id, limit: { rate: 50_000, monthly: 1_000_000 }, rate: 50_000, slowed: false
    })
    expect(await ask({ op: 'limit', target: who.id, rate: null })).toMatchObject({ ok: true, limit: { rate: null, monthly: 1_000_000 }, rate: 0 })
    expect(await ask({ op: 'limit', target: who.id, rate: -1 })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await ask({ op: 'limit', default: true, rate: 10_000, slowRate: 1_000 })).toEqual({
      ok: true, defaults: { rate: 10_000, monthly: 0, slowRate: 1_000 }, set: { rate: 10_000, monthly: null, slowRate: 1_000 }
    })
    expect(await ask({ op: 'limit', default: true, slowRate: 0 })).toMatchObject({ ok: false, error: 'invalid' })
    expect(await ask({ op: 'cap', monthly: 5_000_000_000, resetDay: 10, rate: 1_000_000 })).toMatchObject({
      ok: true, draining: false, cap: { monthly: 5_000_000_000, resetDay: 10, rate: 1_000_000, used: 0, since: expect.any(Number), until: expect.any(Number) }
    })
    expect(await ask({ op: 'cap', resetDay: 29 })).toMatchObject({ ok: false, error: 'invalid' })
    const status = await ask({ op: 'status' })
    expect(status).toMatchObject({ ok: true, draining: false, cap: { monthly: 5_000_000_000, resetDay: 10 }, limits: { defaults: { rate: 10_000 } } })
  })
})
