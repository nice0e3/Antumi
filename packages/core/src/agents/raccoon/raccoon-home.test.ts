import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CATALOG from './fixtures/model-catalog.json' with { type: 'json' }
import { prepareRaccoonHome, raccoonCatalogModels, raccoonFiles, raccoonModels, raccoonSignedIn, signInCopy, syncSignIn, tokenExpiry } from './raccoon-home'
import { parseRaccoonCatalog, raccoonProfile } from './raccoon-models'

const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.y`
const later = jwt(Math.floor(Date.now() / 1000) + 3600)
const past = jwt(Math.floor(Date.now() / 1000) - 60)

describe('Raccoon home', () => {
  let root: string
  let home: string
  let source: string
  const writeSource = (value: unknown) => {
    mkdirSync(path.dirname(source), { recursive: true })
    writeFileSync(source, JSON.stringify(value))
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-raccoon-'))
    home = path.join(root, 'antumi', 'raccoon')
    source = path.join(root, '.office-raccoon', 'agent', 'config', 'auth.json')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('copies the app\'s sign-in without its refresh token, and never writes the app\'s', async () => {
    expect(signInCopy({ access_token: 'a', refresh_token: 'r', office_identity: 'personal' })).toEqual({ auth: { access_token: 'a', office_identity: 'personal' }, token: 'a' })
    expect(signInCopy({ refresh_token: 'r' })).toBeNull()
    writeSource({ access_token: later, refresh_token: 'secret', office_identity: 'org-1' })
    const before = readFileSync(source, 'utf8')
    const modified = statSync(source).mtimeMs
    expect(await syncSignIn(home, source)).toEqual({ state: 'ok', token: later })
    expect(JSON.parse(readFileSync(raccoonFiles(home).auth, 'utf8'))).toEqual({ access_token: later, office_identity: 'org-1' })
    expect(readFileSync(source, 'utf8')).toBe(before)
    expect(statSync(source).mtimeMs).toBe(modified)
    if (process.platform !== 'win32') expect(statSync(raccoonFiles(home).auth).mode & 0o777).toBe(0o600)
  })

  it('follows the app: a newer token is copied again, an expired one is said to be, none removes the copy', async () => {
    writeSource({ access_token: later })
    await syncSignIn(home, source)
    writeSource({ access_token: past, refresh_token: 'r' })
    expect(await syncSignIn(home, source)).toEqual({ state: 'expired' })
    expect(JSON.parse(readFileSync(raccoonFiles(home).auth, 'utf8'))).toEqual({ access_token: past })
    expect(await raccoonSignedIn(source)).toBe(false)
    rmSync(source)
    expect(await syncSignIn(home, source)).toEqual({ state: 'missing' })
    expect(existsSync(raccoonFiles(home).auth)).toBe(false)
    expect(tokenExpiry('opaque')).toBeNull()
  })

  it('readies the home: config, sign-in, catalog and the profile sessions bind to', async () => {
    writeSource({ access_token: later })
    const fetcher = vi.fn(async (token: string) => token === later ? parseRaccoonCatalog(CATALOG) : null)
    await prepareRaccoonHome(home, { source, fetcher })
    const files = raccoonFiles(home)
    expect(readFileSync(files.config, 'utf8')).toBe('api_base: "https://xiaohuanxiong.com/api/web/llm/v2"\nprovider: openai\n')
    expect(JSON.parse(readFileSync(files.catalog, 'utf8')).map((model: { id: string }) => model.id)).toEqual(['sn-pro', 'sn-flash', 'sn-plain'])
    expect(JSON.parse(readFileSync(files.profiles, 'utf8'))).toEqual(raccoonProfile(parseRaccoonCatalog(CATALOG), files.auth).registry)
    expect(fetcher).toHaveBeenCalledOnce()

    // With a catalog kept, a start does not wait on the service, and still has it when it is down.
    expect((await raccoonCatalogModels(home, { source, fetcher })).fresh).toBe(true)
    fetcher.mockResolvedValue(null)
    await prepareRaccoonHome(home, { source, fetcher })
    expect((await raccoonModels(home, { source, fetcher })).map((model) => model.id)).toEqual(['sn-pro', 'sn-flash', 'sn-plain'])
    expect(await raccoonCatalogModels(home, { source, fetcher })).toMatchObject({ fresh: false })
  })

  it('refuses to start signed out or on an expired sign-in, saying where to sign in', async () => {
    await expect(prepareRaccoonHome(home, { source, fetcher: async () => null })).rejects.toMatchObject({ reason: 'raccoon-signed-out' })
    writeSource({ access_token: past })
    await expect(prepareRaccoonHome(home, { source, fetcher: async () => null })).rejects.toMatchObject({ reason: 'raccoon-sign-in-expired', message: expect.stringContaining('商汤小浣熊桌面版') })
  })
})
