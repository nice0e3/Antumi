import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectOpenCode, opencodeApi, opencodeCatalog, opencodeCompatible, parseOpenCodeModels, requireOpenCode } from './opencode-cli'

let root: string
const executable = (body: string) => writeFileSync(path.join(root, 'opencode'), `#!${process.execPath}\n${body}`, { mode: 0o755 })

beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-opencode-cli-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('OpenCode CLI', () => {
  it('takes version 2 and later, whose config and ACP Antumi speaks', () => {
    expect(opencodeCompatible('2.1.1')).toBe(true)
    expect(opencodeCompatible('10.0.0')).toBe(true)
    expect(opencodeCompatible('1.18.31')).toBe(false)
    expect(opencodeCompatible(null)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('finds it on the path and tells an old release from a ready one', async () => {
    expect(await detectOpenCode(root, process.platform)).toEqual({ status: 'missing', version: null, path: null, signedIn: null })
    executable("console.log('1.18.31')")
    expect(await detectOpenCode(root, process.platform)).toMatchObject({ status: 'unknown', version: '1.18.31', path: path.join(root, 'opencode'), problem: 'incompatible-version' })
    executable("process.exit(1)")
    expect(await detectOpenCode(root, process.platform)).toMatchObject({ status: 'unknown', problem: 'probe-failed' })
    executable("console.log('2.1.1')")
    expect(await detectOpenCode(root, process.platform)).toMatchObject({ status: 'ok', version: '2.1.1' })
  })

  it.skipIf(process.platform === 'win32')('closes stdin and distinguishes a failed probe from an old OpenCode at launch', async () => {
    const pathEnv = process.env.PATH
    process.env.PATH = root
    try {
      executable("process.stdin.on('end', () => console.log('2.1.1')); process.stdin.resume()")
      await expect(requireOpenCode()).resolves.toBe(path.join(root, 'opencode'))
      executable("console.log('1.18.31')")
      await expect(requireOpenCode()).rejects.toMatchObject({ reason: 'opencode-upgrade-required' })
      executable('process.exit(1)')
      await expect(requireOpenCode()).rejects.toMatchObject({ reason: 'cli-version-unreadable' })
    } finally {
      process.env.PATH = pathEnv
    }
  })

  it('reads the enabled models from its API as its session names them, with their effort levels', () => {
    const listed = JSON.stringify({ location: { directory: '/work' }, data: [
      { providerID: 'opencode', id: 'big-pickle', name: 'Big Pickle', enabled: true, variants: [] },
      { providerID: 'opencode', id: 'glm-5.3-flash-free', name: 'GLM-5.3-Flash Free', enabled: true, variants: [{ id: 'low' }, { id: 'high' }] },
      { providerID: 'github-copilot', id: 'gpt-6', name: 'GPT-6', enabled: false, variants: [] }
    ] })
    expect(parseOpenCodeModels(listed)).toEqual({ models: [
      { id: 'opencode/big-pickle', label: 'opencode/Big Pickle', description: null, efforts: [], isDefault: false },
      { id: 'opencode/glm-5.3-flash-free', label: 'opencode/GLM-5.3-Flash Free', description: null, efforts: ['low', 'high', 'default'], isDefault: false }
    ] })
    expect(parseOpenCodeModels('not json')).toBeNull()
    expect(parseOpenCodeModels(JSON.stringify({ data: [] }))).toBeNull()
  })

  it.skipIf(process.platform === 'win32').each([
    ['empty', 'console.log(JSON.stringify({ data: [] })); process.exit(0)'],
    ['unavailable', 'process.exit(1)']
  ])('reads the session catalog when the API snapshot is %s', async (_, api) => {
    const pathEnv = process.env.PATH
    process.env.PATH = `${root}${path.delimiter}${pathEnv ?? ''}`
    try {
      executable(`
const [command] = process.argv.slice(2)
if (command === '--version') { console.log('v2.4.3'); process.exit(0) }
if (command === 'api') { ${api} }
if (command !== 'acp' || process.env.OPENCODE_DB !== ':memory:') process.exit(1)
const models = [
  { value: 'magpie/work/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
  { value: 'magpie/work/mimo-v2.6-pro', name: 'MiMo V2.6 Pro' }
]
const configOptions = (model) => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: models },
  ...(model === models[1].value ? [{
    id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high',
    options: [{ value: 'high', name: 'High' }, { value: 'default', name: 'Default' }]
  }] : [])
]
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  let result
  if (method === 'initialize') result = { protocolVersion: 1 }
  else if (method === 'session/new') result = { sessionId: 'probe', configOptions: configOptions(models[0].value) }
  else if (method === 'session/set_config_option') result = { configOptions: configOptions(params.value) }
  else process.exit(1)
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
})`)
      expect(await opencodeCatalog(root)).toEqual({
        models: [
          { id: 'magpie/work/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', description: null, efforts: [], isDefault: true },
          { id: 'magpie/work/mimo-v2.6-pro', label: 'MiMo V2.6 Pro', description: null, efforts: ['high', 'default'], isDefault: false }
        ],
        source: 'probe',
        complete: true,
        observedAt: expect.any(Number)
      })
    } finally {
      process.env.PATH = pathEnv
    }
  })

  it.skipIf(process.platform === 'win32')('marks standalone API snapshots as live but not provably complete', async () => {
    const pathEnv = process.env.PATH
    process.env.PATH = `${root}${path.delimiter}${pathEnv ?? ''}`
    try {
      executable(`
const [command] = process.argv.slice(2)
if (command === '--version') { console.log('v2.4.3'); process.exit(0) }
if (command === 'api') {
  console.log(JSON.stringify({ data: [{ providerID: 'opencode', id: 'big-pickle', name: 'Big Pickle', enabled: true, variants: [] }] }))
  process.exit(0)
}
process.exit(1)`)
      expect(await opencodeCatalog(root)).toEqual({
        models: [{ id: 'opencode/big-pickle', label: 'opencode/Big Pickle', description: null, efforts: [], isDefault: false }],
        source: 'probe',
        complete: false,
        observedAt: expect.any(Number)
      })
    } finally {
      process.env.PATH = pathEnv
    }
  })

  it.skipIf(process.platform === 'win32')('asks its API through a private server in the session\'s folder, and says why it refused', async () => {
    const pathEnv = process.env.PATH
    process.env.PATH = `${root}${path.delimiter}${pathEnv ?? ''}`
    try {
      executable(`const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('2.1.1'); process.exit(0) }
if (args.includes('/commit')) process.exit(0)
if (args.includes('/gone')) { console.log(JSON.stringify({ _tag: 'MessageNotFoundError', message: 'Message not found: msg_x' })); console.error('HTTP 404 Not Found'); process.exit(1) }
console.log(JSON.stringify({ args, cwd: process.cwd(), autoupdate: process.env.OPENCODE_DISABLE_AUTOUPDATE }))`)
      expect(await opencodeApi('POST', '/api/session/ses_1/revert/stage', root, { messageID: 'msg_1', files: true })).toEqual({
        args: ['api', '--standalone', 'POST', '/api/session/ses_1/revert/stage', '--data', '{"messageID":"msg_1","files":true}'], cwd: realpathSync(root), autoupdate: '1'
      })
      expect(await opencodeApi('POST', '/commit', root)).toBeNull()
      await expect(opencodeApi('GET', '/gone', root)).rejects.toThrow('Message not found: msg_x')
    } finally {
      process.env.PATH = pathEnv
    }
  })
})
