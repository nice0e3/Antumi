import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { antumiHome, readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { Rejection } from '../../rejection'
import { parseRaccoonCatalog, RACCOON_API_BASE, raccoonProfile, RaccoonModel } from './raccoon-models'

// Antumi's own box-agent home (BOX_AGENT_HOME): its config, a copy of the desktop app's sign-in, the
// model catalog and box-agent's sessions, shared by every Raccoon conversation so any of them can
// load a session another ran. Nothing is ever written under the desktop app's own folder.
export function raccoonHome(home: string = antumiHome()): string {
  return path.join(home, 'raccoon')
}

export const raccoonFiles = (home: string) => ({
  config: path.join(home, 'config', 'config.yaml'),
  auth: path.join(home, 'config', 'auth.json'),
  profiles: path.join(home, 'config', 'model-profiles.json'),
  catalog: path.join(home, 'model-catalog.json')
})

// Where the desktop app keeps its sign-in (box-agent's auth.json in the app's own profile).
export function desktopAuthFile(home: string = os.homedir()): string {
  return path.join(home, '.office-raccoon', 'agent', 'config', 'auth.json')
}

// On the hosted gateway the sign-in is all box-agent needs; the model comes with each session.
const CONFIG = `api_base: "${RACCOON_API_BASE}"\nprovider: openai\n`

const Auth = z.looseObject({ access_token: z.string().optional(), token: z.string().optional(), auth_token: z.string().optional(), refresh_token: z.unknown().optional() })
type Auth = z.infer<typeof Auth>

function tokenOf(auth: Auth | undefined): string | null {
  return auth?.access_token?.trim() || auth?.token?.trim() || auth?.auth_token?.trim() || null
}

// When a JWT says it ends, in ms; null for a token that does not say.
export function tokenExpiry(token: string): number | null {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const exp = z.looseObject({ exp: z.number() }).safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))).data?.exp
    return exp === undefined ? null : exp * 1000
  } catch {
    return null
  }
}

// The desktop app's sign-in without its refresh token: box-agent refreshes a token it can, and the
// app's refresh token would then be spent from here and the app signed out. So the copy only lasts
// as long as the app's token, which the app renews when it runs.
export function signInCopy(source: unknown): { auth: Auth; token: string } | null {
  const auth = Auth.safeParse(source).data
  const token = tokenOf(auth)
  if (!auth || !token) return null
  const { refresh_token: _refresh, ...rest } = auth
  return { auth: rest, token }
}

export type RaccoonSignIn = { state: 'ok'; token: string } | { state: 'missing' } | { state: 'expired' }

// Copies the app's sign-in into Antumi's home whenever it differs, and removes the copy once the app
// has none.
export async function syncSignIn(home: string, source = desktopAuthFile(), now = Date.now()): Promise<RaccoonSignIn> {
  const target = raccoonFiles(home).auth
  const copy = signInCopy(await readJsonIfExists(source).catch(() => undefined))
  if (!copy) {
    await rm(target, { force: true })
    return { state: 'missing' }
  }
  const current = await readJsonIfExists(target).catch(() => undefined)
  if (JSON.stringify(current) !== JSON.stringify(copy.auth)) {
    await mkdir(path.dirname(target), { recursive: true })
    await writePrivateJson(target, copy.auth)
  }
  const expiry = tokenExpiry(copy.token)
  return expiry !== null && expiry <= now ? { state: 'expired' } : { state: 'ok', token: copy.token }
}

async function writeIfChanged(file: string, text: string): Promise<void> {
  if (await readFile(file, 'utf8').then((current) => current === text, () => false)) return
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmp, text)
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

const CATALOG_TIMEOUT_MS = 12_000

async function fetchCatalog(token: string): Promise<RaccoonModel[] | null> {
  try {
    const response = await fetch(`${RACCOON_API_BASE}/model_catalog`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) })
    if (!response.ok) return null
    const models = parseRaccoonCatalog(await response.json())
    return models.length ? models : null
  } catch {
    return null
  }
}

export async function cachedCatalog(home: string): Promise<RaccoonModel[]> {
  return z.array(RaccoonModel).safeParse(await readJsonIfExists(raccoonFiles(home).catalog).catch(() => undefined)).data ?? []
}

// The catalog as the service lists it now, kept for when it cannot be reached, with the model
// profile box-agent binds each session's model to.
async function refreshCatalog(home: string, token: string, fetcher: typeof fetchCatalog): Promise<RaccoonModel[] | null> {
  const models = await fetcher(token)
  if (!models) return null
  const files = raccoonFiles(home)
  await writePrivateJson(files.catalog, models)
  await writePrivateJson(files.profiles, raccoonProfile(models, files.auth).registry)
  return models
}

const SIGNED_OUT = '未登录商汤小浣熊，请打开商汤小浣熊桌面版登录后重试'
const EXPIRED = '商汤小浣熊的登录已过期，请打开商汤小浣熊桌面版刷新登录后重试'

// Readies the home for a start: its config, the sign-in, and the catalog, read again where there is
// none yet and otherwise refreshed behind the start.
export async function prepareRaccoonHome(home = raccoonHome(), options: { source?: string; fetcher?: typeof fetchCatalog } = {}): Promise<void> {
  const files = raccoonFiles(home)
  await writeIfChanged(files.config, CONFIG)
  const signIn = await syncSignIn(home, options.source)
  if (signIn.state === 'missing') throw new Rejection('raccoon-signed-out', SIGNED_OUT)
  if (signIn.state === 'expired') throw new Rejection('raccoon-sign-in-expired', EXPIRED)
  const fetcher = options.fetcher ?? fetchCatalog
  if ((await cachedCatalog(home)).length) void refreshCatalog(home, signIn.token, fetcher).catch(() => null)
  else await refreshCatalog(home, signIn.token, fetcher)
  // A catalog kept from before still needs the profile it binds to.
  const models = await cachedCatalog(home)
  if (models.length && await readJsonIfExists(files.profiles).catch(() => undefined) === undefined) await writePrivateJson(files.profiles, raccoonProfile(models, files.auth).registry)
}

export async function raccoonCatalogModels(home = raccoonHome(), options: { source?: string; fetcher?: typeof fetchCatalog } = {}): Promise<{ models: RaccoonModel[]; fresh: boolean }> {
  const signIn = await syncSignIn(home, options.source)
  if (signIn.state === 'missing') throw new Rejection('raccoon-signed-out', SIGNED_OUT)
  const fresh = signIn.state === 'ok' ? await refreshCatalog(home, signIn.token, options.fetcher ?? fetchCatalog).catch(() => null) : null
  const models = fresh ?? await cachedCatalog(home)
  if (!models.length) throw new Rejection(signIn.state === 'expired' ? 'raccoon-sign-in-expired' : 'chat-catalog-empty', signIn.state === 'expired' ? EXPIRED : '读不到商汤小浣熊的模型列表，请检查网络后重试')
  return { models, fresh: fresh !== null }
}

export async function raccoonModels(home = raccoonHome(), options: { source?: string; fetcher?: typeof fetchCatalog } = {}): Promise<RaccoonModel[]> {
  return (await raccoonCatalogModels(home, options)).models
}

export async function raccoonSignedIn(source = desktopAuthFile(), now = Date.now()): Promise<boolean> {
  const token = tokenOf(Auth.safeParse(await readJsonIfExists(source).catch(() => undefined)).data)
  if (!token) return false
  const expiry = tokenExpiry(token)
  return expiry === null || expiry > now
}
