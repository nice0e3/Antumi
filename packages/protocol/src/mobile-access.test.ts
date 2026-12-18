import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { MOBILE_METHODS, MOBILE_NOTIFICATIONS, mobileMayCall } from './mobile-access'
import { decodeChatLink, decodePairingCode, encodeChatLink, encodePairingCode, MOBILE_PROTOCOL_VERSION, MobileBridgeAddress, MobileBridgeCode, MobileBridgeToken, MobileExtraHost, splitBridgeAddress } from './mobile'
import { CORE_FEATURES, isRpcMethod, isRpcNotificationName, rpcNotificationSchemas, rpcSchemas, type RpcMethod } from './rpc'

describe('the phone allowlist', () => {
  it('names only methods and notifications that exist', () => {
    for (const method of Object.keys(MOBILE_METHODS)) expect(isRpcMethod(method), method).toBe(true)
    for (const name of MOBILE_NOTIFICATIONS) expect(isRpcNotificationName(name), name).toBe(true)
  })

  it('keeps WeChat settings and pairing notifications off the phone gateway', () => {
    const methods = Object.keys(rpcSchemas).filter((method): method is RpcMethod => isRpcMethod(method) && method.startsWith('wechatRemote.'))
    expect(methods).toContain('wechatRemote.confirmPairing')
    for (const method of methods) expect(mobileMayCall(method, 'operate')).toBe(false)
    expect(MOBILE_NOTIFICATIONS.has('wechatRemote.changed')).toBe(false)
  })

  it('keeps the bridge settings off every phone', () => {
    for (const method of ['mobile.setBridge', 'mobile.removeBridge', 'mobile.setBridgeNodes'] as const) expect(mobileMayCall(method, 'operate'), method).toBe(false)
  })

  it('lets a phone remove its own pairing', () => {
    expect(mobileMayCall('mobile.revoke', 'view')).toBe(true)
    expect(mobileMayCall('mobile.revoke', 'operate')).toBe(true)
  })

  it('lets phones read routine summaries and history with view access', () => {
    expect(mobileMayCall('mobile.routines', 'view')).toBe(true)
    expect(mobileMayCall('routines.runs', 'view')).toBe(true)
    expect(MOBILE_NOTIFICATIONS.has('mobile.routinesChanged')).toBe(true)
    for (const method of ['routines.list', 'routines.create', 'routines.update', 'routines.delete', 'routines.markConversationSeen'] as const) {
      expect(mobileMayCall(method, 'operate'), method).toBe(false)
    }
  })

  it('lets a phone that operates start one run of a routine now, and only that phone', () => {
    expect(mobileMayCall('routines.runNow', 'view')).toBe(false)
    expect(mobileMayCall('routines.runNow', 'operate')).toBe(true)
  })

  it('lets a viewing phone read and nothing more, and keeps settings and terminals off every phone', () => {
    expect(mobileMayCall('conversations.list', 'view')).toBe(true)
    expect(mobileMayCall('agentCalls.list', 'view')).toBe(true)
    expect(mobileMayCall('agentCalls.list', 'operate')).toBe(true)
    expect(MOBILE_NOTIFICATIONS.has('agentCalls.changed')).toBe(true)
    expect(mobileMayCall('mobile.chatDefaults', 'view')).toBe(true)
    expect(mobileMayCall('mobile.chatDefaults', 'operate')).toBe(true)
    expect(MOBILE_NOTIFICATIONS.has('mobile.chatDefaultsChanged')).toBe(true)
    expect(CORE_FEATURES).toContain('mobile-disabled-agents')
    expect(rpcSchemas['mobile.chatDefaults'].result.parse({ defaultPermissionMode: null, disabledAgents: ['codex'] }).disabledAgents).toEqual(['codex'])
    expect(rpcNotificationSchemas['mobile.chatDefaultsChanged'].parse({ defaultPermissionMode: null, disabledAgents: ['claude'] }).disabledAgents).toEqual(['claude'])
    // An agent a newer computer added, turned off there, never costs an older phone its defaults.
    expect(rpcSchemas['mobile.chatDefaults'].result.parse({ defaultPermissionMode: 'ask', disabledAgents: ['codex', 'agent-of-tomorrow'] })).toMatchObject({ defaultPermissionMode: 'ask', disabledAgents: ['codex'] })
    expect(rpcNotificationSchemas['mobile.chatDefaultsChanged'].parse({ defaultPermissionMode: null, disabledAgents: ['agent-of-tomorrow'] }).disabledAgents).toEqual([])
    expect(mobileMayCall('system.chatSettings', 'operate')).toBe(false)
    expect(mobileMayCall('system.setChatSettings', 'operate')).toBe(false)
    for (const method of ['agentCalls.cancel', 'agentCalls.resume', 'agentCalls.redirect', 'agentCalls.steer'] as const) {
      expect(mobileMayCall(method, 'view')).toBe(false)
      expect(mobileMayCall(method, 'operate')).toBe(false)
    }
    expect(mobileMayCall('conversations.send', 'view')).toBe(false)
    expect(mobileMayCall('conversations.send', 'operate')).toBe(true)
    expect(mobileMayCall('tasks.create', 'view')).toBe(false)
    expect(mobileMayCall('tasks.create', 'operate')).toBe(true)
    expect(mobileMayCall('tasks.resumeChat', 'view')).toBe(false)
    expect(mobileMayCall('tasks.resumeChat', 'operate')).toBe(true)
    expect(mobileMayCall('conversations.handoff', 'view')).toBe(false)
    expect(mobileMayCall('conversations.handoff', 'operate')).toBe(true)
    expect(mobileMayCall('conversations.translate', 'view')).toBe(false)
    expect(mobileMayCall('conversations.translate', 'operate')).toBe(true)
    // What @ and / offer, looked up only by a phone that may send; the general file search stays off.
    for (const method of ['mobile.draftCompletions', 'conversations.searchFiles', 'agentCalls.targets', 'squadCalls.targets', 'chatCommands.list'] as const) {
      expect(mobileMayCall(method, 'view'), method).toBe(false)
      expect(mobileMayCall(method, 'operate'), method).toBe(true)
    }
    for (const method of ['projects.searchFiles', 'chatCommands.save', 'chatCommands.delete', 'agentCalls.dispatch', 'squadCalls.dispatch'] as const) {
      expect(mobileMayCall(method, 'operate'), method).toBe(false)
    }
    for (const method of ['conversations.setArchived', 'conversations.setPinned', 'conversations.delete', 'mobile.projectFolders'] as const) {
      expect(mobileMayCall(method, 'view'), method).toBe(false)
      expect(mobileMayCall(method, 'operate'), method).toBe(true)
    }
    // Saved agents (agent-mobile): seen by any phone; their home, a member's question and a task
    // sent back by one that operates; setting them up, and making or resetting a home, by neither.
    for (const method of ['agentProfiles.list', 'agentProfiles.work', 'taskCalls.list'] as const) expect(mobileMayCall(method, 'view'), method).toBe(true)
    for (const method of ['agentProfiles.openHome', 'agentCalls.reply', 'taskCalls.message'] as const) {
      expect(mobileMayCall(method, 'view'), method).toBe(false)
      expect(mobileMayCall(method, 'operate'), method).toBe(true)
    }
    for (const method of ['agentProfiles.save', 'agentProfiles.archive', 'agentProfiles.deleteCheck', 'agentProfiles.delete', 'agentProfiles.resetHome', 'agentProfiles.available', 'agentMemories.save', 'agentMemories.configure', 'taskCalls.dispatch', 'taskCalls.cancel', 'routines.create', 'routines.update'] as const) {
      expect(mobileMayCall(method, 'operate'), method).toBe(false)
    }
    expect(MOBILE_NOTIFICATIONS.has('agentProfiles.changed')).toBe(true)
    expect(MOBILE_NOTIFICATIONS.has('agentProfiles.deleted')).toBe(true)
    expect(MOBILE_NOTIFICATIONS.has('taskCalls.changed')).toBe(true)
    for (const method of ['terminals.open', 'files.read', 'git.execute', 'mobile.setProjectRoot', 'accounts.list', 'tasks.delete', 'modelProviders.previewCcSwitch', 'modelProviders.importCcSwitch', 'modelProviders.refreshQuota', 'todos.checkMany'] as const) {
      expect(mobileMayCall(method, 'operate'), method).toBe(false)
    }
    expect(CORE_FEATURES).toContain('todo-batch-check')
    expect(rpcSchemas['todos.checkMany'].params.parse({ items: [{ conversationId: 'c1', groupId: 'g1', itemId: 'i1' }], done: true })).toEqual({
      items: [{ conversationId: 'c1', groupId: 'g1', itemId: 'i1' }],
      done: true
    })
  })
})

describe('pairing codes', () => {
  it('round-trips, and refuses another version or anything else', () => {
    const code = { v: MOBILE_PROTOCOL_VERSION, name: 'Studio', key: 'abc', pairing: 'p1', psk: 'def', port: 7820, hosts: ['192.168.1.2', 'studio.tail1234.ts.net'] }
    expect(decodePairingCode(encodePairingCode(code))).toEqual(code)
    expect(decodePairingCode(encodePairingCode({ ...code, v: MOBILE_PROTOCOL_VERSION + 1 }))).toBeNull()
    expect(decodePairingCode('https://example.com')).toBeNull()
    expect(decodePairingCode('antumi://pair?p=%%%')).toBeNull()
    const bridged = { ...code, bridges: ['ws://8.8.8.8:7830/v1/phone/AAAAAAAAAAAAAAAAAAAAAA'] }
    expect(decodePairingCode(encodePairingCode(bridged))).toEqual(bridged)
  })

  it('round-trips a chat link, and refuses anything else', () => {
    const link = { computer: 'Ab-_09', conversation: '11111111-1111-4111-8111-111111111111' }
    expect(decodeChatLink(encodeChatLink(link))).toEqual(link)
    expect(decodeChatLink('antumi://chat?c=Ab')).toBeNull()
    expect(decodeChatLink('antumi://chat?c=Ab&id=%%')).toBeNull()
    expect(decodeChatLink(encodePairingCode({ v: MOBILE_PROTOCOL_VERSION, name: 'S', key: 'k', pairing: 'p', psk: 'x', port: 1, hosts: [] }))).toBeNull()
  })

  it('takes a bridge as a host, with a port when not the default, and nothing more', () => {
    for (const address of ['8.159.153.95', 'relay.example.com:443', 'my-box:7830']) expect(MobileBridgeAddress.safeParse(address).success, address).toBe(true)
    for (const address of ['ws://8.8.8.8', '8.8.8.8:99999', 'fd00::2', 'host:', '']) expect(MobileBridgeAddress.safeParse(address).success, address).toBe(false)
  })

  // Signed as core's bridge-pass.ts signs one.
  function invitation(name = 'studio'): string {
    const b64u = (bytes: Buffer) => bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const iat = Math.floor(Date.now() / 1000)
    const encoded = b64u(Buffer.from(JSON.stringify({ v: 1, id: 'Invitation_1', name, iat, exp: iat + 7 * 86_400 })))
    return `${encoded}.${b64u(sign(null, Buffer.from(`antumi-invite/1\n${encoded}`), generateKeyPairSync('ed25519').privateKey))}`
  }

  it('splits an invitation pasted after a bridge\'s address', () => {
    const token = invitation()
    expect(splitBridgeAddress(` relay.example.com:7830#${token} `)).toEqual({ address: 'relay.example.com:7830', token })
    expect(splitBridgeAddress(`relay.example.com#${token}`)).toEqual({ address: 'relay.example.com', token })
    expect(splitBridgeAddress('8.8.8.8:7830')).toEqual({ address: '8.8.8.8:7830' })
    expect(splitBridgeAddress('8.8.8.8#')).toEqual({ address: '8.8.8.8' })
    expect(splitBridgeAddress(' relay.example.com:7830#code.AbCdEfGhIjKlMnOp_- ')).toEqual({ address: 'relay.example.com:7830', code: 'AbCdEfGhIjKlMnOp_-' })
    expect(MobileBridgeCode.safeParse('AbCdEfGhIjKlMnOp_-').success).toBe(true)
    for (const code of ['short', 'a'.repeat(129), 'a.'.repeat(10)]) expect(MobileBridgeCode.safeParse(code).success, code).toBe(false)
    // An invitation starts with the base64url of `{"v":1`, never with `code.`.
    expect(token.startsWith('eyJ2Ijox')).toBe(true)
    expect(MobileBridgeToken.safeParse(token).success).toBe(true)
    expect(MobileBridgeToken.safeParse(invitation('n'.repeat(64))).success).toBe(true)
    expect(MobileBridgeToken.safeParse('code.AbCdEfGhIjKlMnOp').success).toBe(false)
    const [payload = '', signature = ''] = token.split('.')
    for (const bad of ['', 'a'.repeat(32), payload, `${payload}.${signature.slice(1)}`, `${payload}.${signature}.x`, `a b.${signature}`, `${'a'.repeat(514)}.${signature}`]) {
      expect(MobileBridgeToken.safeParse(bad).success, bad).toBe(false)
    }
  })
})

describe('the user\'s own addresses', () => {
  it('takes a host name or an IP, and not a port, a scheme or a path', () => {
    for (const host of ['10.77.0.2', 'relay.example.com', 'my-box', 'fd00::2', '::ffff:10.0.0.1', ' 8.159.153.95 ']) expect(MobileExtraHost.safeParse(host).success, host).toBe(true)
    for (const host of ['10.77.0.2:7820', 'host:7820', 'http://relay.example.com', 'relay.example.com/x', '-bad.com', '', 'a b']) expect(MobileExtraHost.safeParse(host).success, host).toBe(false)
    expect(MobileExtraHost.parse(' 8.159.153.95 ')).toBe('8.159.153.95')
  })
})
