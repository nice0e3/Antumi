import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { prepareQoderHistory } from './qoder-history'
import { QODER_VARIANTS } from './qoder-variant'

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-qoder-history-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('links the account sign-in and settings but keeps its projects out of the isolated home', async () => {
  const source = path.join(root, 'account')
  mkdirSync(path.join(source, '.auth'), { recursive: true })
  mkdirSync(path.join(source, 'projects', 'native'), { recursive: true })
  writeFileSync(path.join(source, 'settings.json'), '{"model":"test"}')
  const env = await prepareQoderHistory(QODER_VARIANTS.qodercn, path.join(root, 'sessions'), { id: 'acct', env: { QODERCN_CONFIG_DIR: source } })
  const home = path.join(root, 'agent-homes', 'qodercn', 'acct')
  expect(env).toEqual({ QODERCN_CONFIG_DIR: home })
  expect(realpathSync(path.join(home, '.auth'))).toBe(realpathSync(path.join(source, '.auth')))
  expect(readFileSync(path.join(home, 'settings.json'), 'utf8')).toBe('{"model":"test"}')
  expect(existsSync(path.join(home, 'projects', 'native'))).toBe(false)
})
