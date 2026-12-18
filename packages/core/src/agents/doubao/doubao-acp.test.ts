import { describe, expect, it } from 'vitest'
import { AcpDriver } from '../acp/acp-driver'
import { doubao, doubaoCommand, doubaoDialect, doubaoSupported } from './doubao-adapter'

// What Doubao CLI 2.40.2's `acp serve` answers, as its bundled ACP server builds it: tool approval as
// the _permissions option (no category), session modes beside it, and the current model's efforts.
const permissions = { type: 'select', id: '_permissions', name: 'Permissions', currentValue: 'ask_always', options: [{ value: 'ask_always', name: 'Always ask' }, { value: 'ask_risky', name: 'Ask when risky' }, { value: 'always_allow', name: 'Allow all' }] }
const models = { type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'seed-pro', options: [{ value: 'seed-pro', name: 'Seed Pro' }, { value: 'seed-lite', name: 'Seed Lite' }] }
const effort = (currentValue: string, levels: string[]) => ({ type: 'select', id: 'effort', name: 'Reasoning effort', category: 'thought_level', currentValue, options: levels.map((value) => ({ value, name: value })) })
const modes = { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Always ask' }, { id: 'auto', name: 'Ask when risky' }, { id: 'bypass_permissions', name: 'Allow all' }, { id: 'plan', name: 'Plan' }] }
const opened = { sessionId: 'session', modes, configOptions: [permissions, models, effort('medium', ['low', 'medium', 'high'])] }

function open(driver = doubao.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null })) {
  const sendDue = () => {
    const frames = driver.due()
    for (const frame of frames) driver.apply({ dir: 'out', at: 1, frame })
    return frames
  }
  const receive = (frame: unknown) => driver.apply({ dir: 'in', at: 2, frame })
  expect(sendDue()).toMatchObject([{ id: 'doubao-init', method: 'initialize', params: { clientInfo: { name: 'antumi' } } }])
  receive({ id: 'doubao-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
  sendDue()
  receive({ id: 'doubao-session', result: opened })
  return { driver, sendDue, receive }
}

describe('Doubao CLI', () => {
  it('runs doubao acp serve without a shell and only where its package has a binary', () => {
    expect(doubaoCommand()).toEqual({ command: 'doubao', args: ['acp', 'serve'], env: { DOUBAO_CLI_NO_UPDATE_CHECK: '1' } })
    expect(doubaoSupported('darwin', 'arm64')).toBe(true)
    expect(doubaoSupported('darwin', 'x64')).toBe(false)
    expect(doubaoSupported('win32', 'arm64')).toBe(false)
    expect(doubao.installation?.('linux')?.command ?? null).toBe(doubaoSupported('linux') ? 'npm install -g @bytedance/doubao-cli' : null)
  })

  it('opens its session without Antumi\'s MCP server', () => {
    const driver = doubao.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null, mcp: { command: '/antumi/node', args: ['/antumi/mcp.mjs'], env: {} } })
    driver.apply({ dir: 'out', at: 1, frame: driver.due()[0] })
    driver.apply({ dir: 'in', at: 2, frame: { id: 'doubao-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } } })
    expect(driver.due()).toMatchObject([{ method: 'session/new', params: { mcpServers: [] } }])
  })

  it('reads its permissions option as the modes and switches them through it', () => {
    const { driver, sendDue } = open()
    // Already in Always ask: nothing to set before the first prompt.
    expect(sendDue()).toEqual([])
    expect(driver.ready()).toBe(true)
    expect(driver.items.list().findLast((item) => item.kind === 'state')).toMatchObject({
      permissionMode: 'ask', permissionModes: ['ask', 'auto', 'bypass'], model: 'seed-pro', effort: 'medium'
    })
    expect(driver.setOption('permissionMode', 'auto')).toMatchObject([{ method: 'session/set_config_option', params: { configId: '_permissions', value: 'ask_risky' } }])
  })

  it('takes the next model\'s efforts from its answer to a model switch', () => {
    const { driver, receive } = open()
    const [switching] = driver.setOption('model', 'seed-lite')
    expect(switching).toMatchObject({ method: 'session/set_config_option', params: { configId: 'model', value: 'seed-lite' } })
    driver.apply({ dir: 'out', at: 3, frame: switching })
    receive({ id: (switching as { id: string }).id, result: { configOptions: [permissions, { ...models, currentValue: 'seed-lite' }, effort('low', ['minimal', 'low'])] } })
    expect(driver.items.list().findLast((item) => item.kind === 'state')).toMatchObject({ model: 'seed-lite', effort: 'low' })
  })

  it('lists every model with its own efforts in a catalog probe', () => {
    const driver = new AcpDriver(doubaoDialect, 'catalog', { cwd: '/work', extraDirs: [], resume: null }, true)
    const { sendDue, receive } = open(driver)
    const [probe] = sendDue()
    expect(probe).toMatchObject({ method: 'session/set_config_option', params: { configId: 'model', value: 'seed-lite' } })
    receive({ id: (probe as { id: string }).id, result: { configOptions: [permissions, { ...models, currentValue: 'seed-lite' }, effort('low', ['minimal', 'low'])] } })
    expect(driver.items.list().findLast((item) => item.kind === 'state')).toMatchObject({
      models: [expect.objectContaining({ id: 'seed-pro', efforts: ['low', 'medium', 'high'] }), expect.objectContaining({ id: 'seed-lite', efforts: ['minimal', 'low'] })]
    })
  })

  it('says to sign in when it asks for authentication', () => {
    const driver = doubao.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null })
    for (const frame of driver.due()) driver.apply({ dir: 'out', at: 1, frame })
    driver.apply({ dir: 'in', at: 2, frame: { id: 'doubao-init', result: { protocolVersion: 1 } } })
    for (const frame of driver.due()) driver.apply({ dir: 'out', at: 1, frame })
    // As its ACP router answers any request while signed out.
    driver.apply({ dir: 'in', at: 2, frame: { id: 'doubao-session', error: { code: -32000, message: 'Authentication required: Run doubao login in a terminal and reconnect.' } } })
    expect(driver.failure()).toBe('豆包 未登录，请先在终端运行 doubao login 后重试')
  })

  it('says to sign in when it exits before its handshake for want of an account', () => {
    const driver = doubao.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null })
    // What 2.40.2 prints signed out on macOS, then exits 1 without answering initialize.
    expect(driver.explainFailure?.('auth_unavailable: 设备注册失败：stage=3 error=11 net=0 http=0请运行 `doubao login` 后重试。\n')).toBe('豆包 未登录，请先在终端运行 doubao login 后重试')
    expect(driver.explainFailure?.('panic: something else')).toBeNull()
  })
})
