import { expect, it } from 'vitest'
import { mcode } from './mcode-adapter'
import options from './fixtures/session-options.json' with { type: 'json' }

function open(configOptions = options.configOptions) {
  const driver = mcode.createDriver('stage', { cwd: '/work', extraDirs: [], resume: null })
  const sendDue = () => {
    const frames = driver.due()
    for (const frame of frames) driver.apply({ dir: 'out', at: 1, frame })
    return frames
  }
  const receive = (frame: unknown) => driver.apply({ dir: 'in', at: 2, frame })
  sendDue()
  receive({ id: 'mcode-init', result: { protocolVersion: 1 } })
  sendDue()
  receive({ id: 'mcode-session', result: { sessionId: 'session', modes: options.modes, configOptions } })
  return { driver, sendDue, receive }
}

it('sets tool permissions before the first prompt even though the interaction mode is already Default', () => {
  const { driver, sendDue, receive } = open()
  expect(driver.ready()).toBe(false)
  expect(sendDue()).toMatchObject([{ method: 'session/set_config_option', params: { configId: 'permissionMode', value: 'default' } }])
  receive({ id: 'mcode-initial-permissionMode', result: {} })
  expect(driver.ready()).toBe(true)
  receive({ method: 'session/update', params: { sessionId: 'session', update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } } })
  expect(driver.items.list().findLast((item) => item.kind === 'state')).toMatchObject({
    permissionMode: 'ask', permissionModes: ['ask', 'auto', 'bypass'],
    models: expect.arrayContaining([expect.objectContaining({ label: expect.stringContaining('echo') })])
  })
  expect(driver.setOption('permissionMode', 'auto')).toMatchObject([{ method: 'session/set_config_option', params: { configId: 'permissionMode', value: 'auto' } }])
})

it('refuses to start in Ask when the CLI only offers interaction modes', () => {
  const { driver } = open(options.configOptions.filter((entry) => entry.id !== 'permissionMode'))
  expect(driver.ready()).toBe(false)
  expect(driver.failure()).toContain('permissionMode')
})
