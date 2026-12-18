import { describe, expect, it } from 'vitest'
import { ChatStartReports, redactReport, startReport, stderrExcerpt, type ChatStartFailure } from './chat-start-report'

const HOME = '/Users/alice'

function failure(overrides: Partial<ChatStartFailure> = {}): ChatStartFailure {
  return {
    at: Date.UTC(2026, 11, 7, 10, 0, 0),
    version: '0.23.0',
    agent: 'antigravity',
    label: 'Antigravity',
    backend: 'managed',
    cli: { path: `${HOME}/.local/bin/agy`, version: '1.4.2' },
    preferred: { permissionMode: 'ask', model: 'gemini-3-pro' },
    reason: 'chat-start-timeout',
    message: 'the agent did not start in time',
    spawnedAt: 1_000,
    command: { command: `${HOME}/.local/bin/agy`, args: ['acp', '--api-key', 'abc123', '--cwd', `${HOME}/work/repo`, '--', 'secret prompt text'] },
    env: { ANTUMI_TOKEN: 'tok-value-1234', HTTPS_PROXY: 'http://user:pass@127.0.0.1:7890', NODE_OPTIONS: '' },
    unsetEnv: ['ALL_PROXY'],
    snapshot: {
      at: 361_000,
      stderr: '\u001b[33mW1207\u001b[0m credential_manager.py:529] Access token expired. Refreshing silently...\n',
      records: [
        { dir: 'out', at: 1_010, frame: { jsonrpc: '2.0', id: 'antumi-init', method: 'initialize', params: { protocolVersion: 1 } } },
        { dir: 'in', at: 1_200, frame: { jsonrpc: '2.0', id: 'antumi-init', result: { authMethods: [{ id: 'oauth' }] } } },
        { dir: 'out', at: 1_300, frame: { jsonrpc: '2.0', id: 'antumi-session', method: 'session/new', params: { cwd: `${HOME}/work/repo`, mcpServers: [{ name: 'antumi', command: 'node', env: [{ name: 'ANTUMI_TOKEN', value: 'mcp-secret-value' }] }] } } },
        { dir: 'out', at: 1_400, ref: 'r1', frame: { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { prompt: [{ type: 'text', text: 'my private question' }] } } },
        { dir: 'in', at: 1_500, frame: { jsonrpc: '2.0', id: 9, error: { code: -32603, message: 'boom' } } }
      ]
    },
    ...overrides
  }
}

describe('a chat start report', () => {
  const text = redactReport(startReport(failure()), HOME)

  it('says what failed, where and on what', () => {
    expect(text).toContain('Antumi: 0.23.0')
    expect(text).toContain(`OS: ${process.platform} ${process.arch}`)
    expect(text).toContain('Agent: Antigravity (antigravity)')
    expect(text).toContain('Backend: managed')
    expect(text).toContain('Agent CLI: ~/.local/bin/agy (version 1.4.2)')
    expect(text).toContain('Permission mode: ask · Model: gemini-3-pro')
    expect(text).toContain('Reason: chat-start-timeout')
    expect(text).toContain('Elapsed since spawn: 360000 ms')
    expect(text).toContain('Time: 2026-12-07T10:00:00.000Z')
  })

  it('keeps the agent\'s stderr in plain text', () => {
    expect(text).toContain('W1207 credential_manager.py:529] Access token expired. Refreshing silently...')
    expect(text).not.toContain('\u001b[')
  })

  it('shows the command up to the prompt and the environment by name only', () => {
    expect(text).toContain('Command: ~/.local/bin/agy acp --api-key [redacted] --cwd ~/work/repo -- [prompt omitted]')
    expect(text).not.toContain('secret prompt text')
    expect(text).toContain('Environment set by Antumi (names only): ANTUMI_TOKEN, HTTPS_PROXY, NODE_OPTIONS')
    expect(text).not.toContain('tok-value-1234')
    expect(text).toContain('Environment removed: ALL_PROXY')
    expect(text).toContain('Proxy set by Antumi: http://127.0.0.1:7890')
    expect(text).not.toContain('user:pass')
  })

  it('lists the protocol frames with their timing but never a user\'s message', () => {
    expect(text).toContain('+0.010s → id="antumi-init" initialize params={"protocolVersion":1}')
    expect(text).toContain('+0.200s ← id="antumi-init" result=')
    expect(text).toContain('+0.400s → id=3 session/prompt [user message omitted]')
    expect(text).not.toContain('my private question')
    expect(text).toContain('error={"code":-32603,"message":"boom"}')
    expect(text).not.toContain('mcp-secret-value')
    expect(text).not.toContain(HOME)
  })

  it('cuts a long field short', () => {
    const long = redactReport(startReport(failure({ snapshot: { at: 2_000, stderr: '', records: [{ dir: 'in', at: 1_100, frame: { id: 1, result: { blob: 'x'.repeat(2_000) } } }] } })), HOME)
    expect(long).toMatch(/result=\{"blob":"x{280,300}…\(\+\d+ chars\)/)
  })

  it('says so when the agent was never started', () => {
    const early = startReport(failure({ spawnedAt: null, snapshot: null, env: null, reason: 'daemon-outdated' }))
    expect(early).toContain('Elapsed since spawn: not spawned')
    expect(early).toContain('Environment set by Antumi (names only): unknown')
    expect(early).toContain('(none)')
  })
})

describe('redacting a report', () => {
  it('hides tokens and keys the agent printed', () => {
    const redacted = redactReport([
      'Authorization: Bearer abc.def-ghi',
      'access ya29.a0AfH6SMBx-long_token.value',
      'refresh 1//0gAbCdEfGhIjKlMnOp',
      'key sk-ant-api03-abcdefghijklmnop',
      'Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/auth?client_id=123.apps&code_challenge=x&state=s3cr3tState&redirect_uri=http%3A%2F%2Flocalhost&code=4/0Aabc',
      '{"access_token":"plain-a","refresh_token": "plain-r","client_secret":"plain-c","password":"hunter2"}',
      'api_key=plainkey123 token: tttt apikey=zzz',
      '{"state":"Q2xpZW50U3RhdGVSYW5kb20xMjM0NTY3OA","code":-32603,"key":"short"}',
      'see /Users/alice/work and /Users/alicebob/x'
    ].join('\n'), HOME)
    for (const secret of ['abc.def-ghi', 'ya29.', '1//0g', 'sk-ant', 's3cr3tState', '4/0Aabc', 'plain-a', 'plain-r', 'plain-c', 'hunter2', 'plainkey123', 'tttt', 'zzz', 'Q2xpZW50U3RhdGVSYW5kb20xMjM0NTY3OA']) {
      expect(redacted).not.toContain(secret)
    }
    expect(redacted).toContain('Bearer [redacted]')
    expect(redacted).toContain('https://accounts.google.com/o/oauth2/auth?client_id=123.apps')
    expect(redacted).toContain('"code":-32603')
    expect(redacted).toContain('"key":"short"')
    expect(redacted).toContain('see ~/work and /Users/alicebob/x')
  })

  it('leaves ordinary diagnostics alone', () => {
    const line = 'W1207 credential_manager.py:529] Access token expired. Refreshing silently...'
    expect(redactReport(line, HOME)).toBe(line)
  })
})

describe('the reports kept', () => {
  it('keeps the latest per conversation, for a bounded number of conversations', () => {
    const reports = new ChatStartReports(HOME)
    reports.record('c1', failure({ message: 'first' }))
    reports.record('c1', failure({ message: 'second' }))
    expect(reports.get('c1')).toContain('Message: second')
    for (let index = 0; index < 60; index++) reports.record(`other-${index}`, failure())
    expect(reports.get('c1')).toBeNull()
    expect(reports.get('other-59')).not.toBeNull()
    reports.clear('other-59')
    expect(reports.get('other-59')).toBeNull()
  })
})

describe('stderrExcerpt', () => {
  it('keeps the first lines a long traceback would push out of the tail', () => {
    const head = 'Access token expired. Refreshing silently...\n'
    const tail = 'TransportError: Read timed out.\n'
    expect(stderrExcerpt(head, tail, head.length + 500 + tail.length)).toBe(`${head}\n…(500 chars omitted)…\n${tail}`)
  })

  it('joins a head and tail that overlap without repeating', () => {
    expect(stderrExcerpt('abcdef', 'defgh', 8)).toBe('abcdefgh')
  })

  it('gives the tail alone when it holds everything or the start was never seen', () => {
    expect(stderrExcerpt('abc', 'abc', 3)).toBe('abc')
    expect(stderrExcerpt('', 'xyz', null)).toBe('xyz')
  })
})
