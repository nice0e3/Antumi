import { expect, it } from 'vitest'
import CATALOG from './fixtures/model-catalog.json' with { type: 'json' }
import { raccoon, raccoonBridgeEnv } from './raccoon-adapter'
import { configOptions, parseRaccoonCatalog, settleChoice } from './raccoon-models'

const models = parseRaccoonCatalog(CATALOG)

it('starts the bridge on the choice the driver would ask for, so the first prompt waits on nothing', () => {
  const env = raccoonBridgeEnv({
    preferred: { permissionMode: 'bypass', model: 'sn-flash', effort: 'max' }, allowBypass: false,
    mcp: { command: '/node', args: ['mcp.mjs', '--conversation', 'c1'], env: { ELECTRON_RUN_AS_NODE: '1' } },
    userMcp: [{ name: 'docs', type: 'http', url: 'https://example.test/mcp' }]
  }, '/antumi/raccoon')
  expect(env.BOX_AGENT_HOME).toBe('/antumi/raccoon')
  // Bypass only where the conversation allows it.
  expect(JSON.parse(env.ANTUMI_RACCOON_START!)).toEqual({ model: 'sn-flash', effort: 'max' })
  expect(JSON.parse(env.ANTUMI_RACCOON_MCP!)).toEqual({ mcpServers: {
    antumi: { command: '/node', args: ['mcp.mjs', '--conversation', 'c1'], env: { ELECTRON_RUN_AS_NODE: '1' } },
    docs: { type: 'http', url: 'https://example.test/mcp', headers: {} }
  } })

  const driver = raccoon.createDriver('stage', { cwd: '/work', extraDirs: ['/other'], resume: null, preferred: { permissionMode: 'auto', model: 'sn-flash', effort: 'max' } })
  const sendDue = () => {
    const frames = driver.due()
    for (const frame of frames) driver.apply({ dir: 'out', at: 1, frame })
    return frames
  }
  sendDue()
  driver.apply({ dir: 'in', at: 2, frame: { id: 'raccoon-init', result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } } })
  // Antumi's MCP server is in the bridge's file, not here; the other projects are.
  expect(sendDue()).toMatchObject([{ method: 'session/new', params: { cwd: '/work', mcpServers: [], additionalDirectories: ['/other'] } }])
  driver.apply({ dir: 'in', at: 2, frame: { id: 'raccoon-session', result: { sessionId: 's1', configOptions: configOptions(settleChoice({ mode: 'unrestricted_filesystem', model: 'sn-flash', effort: 'max' }, models), models) } } })
  expect(sendDue()).toEqual([])
  expect(driver.ready()).toBe(true)
  expect(driver.items.list().findLast((item) => item.kind === 'state')).toMatchObject({
    permissionMode: 'auto', permissionModes: ['ask', 'auto', 'bypass'], model: 'sn-flash', effort: 'max',
    models: [expect.objectContaining({ id: 'sn-pro', efforts: ['none', 'minimal', 'medium', 'max'] }), expect.objectContaining({ id: 'sn-flash' }), expect.objectContaining({ id: 'sn-plain', efforts: [] })]
  })
  expect(driver.setOption('effort', 'medium')).toMatchObject([{ method: 'session/set_config_option', params: { sessionId: 's1', configId: 'effort', value: 'medium' } }])
})
