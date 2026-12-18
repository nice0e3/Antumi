import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { prepareCodebuddyHistory } from './codebuddy-history'

let root: string
beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codebuddy-history-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('gives each account its own projects folder and brings the user settings and skills along', async () => {
  const source = path.join(root, 'native')
  mkdirSync(path.join(source, 'skills'), { recursive: true })
  mkdirSync(path.join(source, 'projects', 'native'), { recursive: true })
  writeFileSync(path.join(source, 'settings.json'), '{}')
  const env = await prepareCodebuddyHistory(path.join(root, 'sessions'), 'codebuddy', source, 'default')
  const home = path.join(root, 'agent-homes', 'codebuddy', 'default')
  expect(env).toEqual({ CODEBUDDY_CONFIG_DIR: home })
  expect(readFileSync(path.join(home, 'settings.json'), 'utf8')).toBe('{}')
  expect(lstatSync(path.join(home, 'skills')).isSymbolicLink()).toBe(true)
  expect(lstatSync(path.join(home, 'projects')).isSymbolicLink()).toBe(false)
  expect(existsSync(path.join(home, 'projects', 'native'))).toBe(false)
})
