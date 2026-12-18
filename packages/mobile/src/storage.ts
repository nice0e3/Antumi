import * as SecureStore from 'expo-secure-store'
import { File, Paths } from 'expo-file-system'
import { base64Url, MobileAccess, type ChatItem, type Conversation } from '@antumi/protocol'
import { generateKeyPair, keyPairFromPrivate, type NoiseKeyPair } from '@antumi/protocol/mobile'
import { z } from 'zod'
import { APPEARANCES, PALETTE_NAMES } from './appearance-choice'
import { SshConfig } from './ssh-config'
import { parseStoredDrafts, serializeStoredDrafts, type StoredDraft, type StoredDrafts } from './chat-drafts'

// What the phone keeps. Its key and the computers it paired with go in the Keystore / Keychain,
// this device only, never into a backup: a new phone pairs again. Conversations seen lately are
// cached in the app's own files, for reading while offline, and go when a computer is forgotten.

const SECURE: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }

export const Computer = z.object({
  // The computer's public key, base64url: who it is.
  key: z.string(),
  name: z.string(),
  // What the phone calls it, when the computer's own name is not what the user wants to see.
  customName: z.string().optional(),
  port: z.number().int(),
  hosts: z.array(z.string()),
  // Full ws:// URLs through the computer's bridge; none saved before there were bridges.
  bridges: z.array(z.string()).catch([]),
  deviceId: z.string().nullable(),
  access: MobileAccess.nullable(),
  pairedAt: z.number(),
  lastOnlineAt: z.number().nullable(),
  // This pairing's own notice choice, kept per computer so one pairing never changes another's.
  offlineAlerts: z.boolean().optional(),
  offlineRecovery: z.boolean().optional(),
  offlinePushRevision: z.number().int().nonnegative().optional(),
  projectFilters: z.object({
    conversations: z.string().nullable().optional(),
    tasks: z.string().nullable().optional()
  }).optional().catch(undefined),
  // A transport choice, not part of the pairing; a broken value drops only itself.
  ssh: SshConfig.optional().catch(undefined),
  paused: z.enum(['disconnected', 'revoked']).optional()
})
export type Computer = z.infer<typeof Computer>
export type ProjectFilterTab = keyof NonNullable<Computer['projectFilters']>

export const computerLabel = (computer: Pick<Computer, 'name' | 'customName'>): string =>
  computer.customName?.trim() || computer.name

const Settings = z.object({
  lock: z.boolean().catch(false),
  backgroundConnection: z.boolean().catch(false),
  conversationAlerts: z.boolean().catch(false),
  // Missing means the default; one this version does not know (from a newer one) reads as missing.
  palette: z.enum(PALETTE_NAMES).optional().catch(undefined),
  appearance: z.enum(APPEARANCES).optional().catch(undefined),
  defaultProviders: z.record(z.string(), z.record(z.string(), z.string().nullable())).optional()
})
export type Settings = z.infer<typeof Settings>

// When the app last asked GitHub for a newer version, what it found, and the one the user waved away.
const UpdateCheck = z.object({
  checkedAt: z.number().catch(0),
  found: z.object({ version: z.string(), url: z.string() }).nullable().catch(null),
  dismissed: z.string().nullable().catch(null)
})
export type UpdateCheck = z.infer<typeof UpdateCheck>

export async function loadUpdateCheck(): Promise<UpdateCheck> {
  const saved = await SecureStore.getItemAsync('update-check', SECURE)
  try {
    return UpdateCheck.parse(saved ? JSON.parse(saved) : {})
  } catch {
    return { checkedAt: 0, found: null, dismissed: null }
  }
}

export async function saveUpdateCheck(check: UpdateCheck): Promise<void> {
  await SecureStore.setItemAsync('update-check', JSON.stringify(check), SECURE)
}

export async function phoneKey(): Promise<NoiseKeyPair> {
  const saved = await SecureStore.getItemAsync('phone-key', SECURE)
  if (saved) return keyPairFromPrivate(base64Url.decode(saved))
  const key = generateKeyPair()
  await SecureStore.setItemAsync('phone-key', base64Url.encode(key.privateKey), SECURE)
  return key
}

export async function loadComputers(): Promise<Computer[]> {
  const saved = await SecureStore.getItemAsync('computers', SECURE)
  if (!saved) return []
  try {
    const parsed = z.array(Computer).safeParse(JSON.parse(saved))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

export async function saveComputers(computers: readonly Computer[]): Promise<void> {
  await SecureStore.setItemAsync('computers', JSON.stringify(computers), SECURE)
}

export async function loadSettings(): Promise<Settings> {
  const saved = await SecureStore.getItemAsync('settings', SECURE)
  try {
    return Settings.parse(saved ? JSON.parse(saved) : {})
  } catch {
    return Settings.parse({})
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  await SecureStore.setItemAsync('settings', JSON.stringify(settings), SECURE)
}

// The last few conversations opened, with their latest items, per computer.
const Cache = z.object({
  conversations: z.array(z.unknown()),
  chats: z.record(z.string(), z.object({ items: z.array(z.unknown()) }))
})
export type CachedChats = { conversations: Conversation[]; chats: Record<string, ChatItem[]> }

const CACHED_CHATS = 5
const CACHED_ITEMS = 100

function cacheFile(computerKey: string): File {
  // The key's own characters are base64url, safe in a file name.
  return new File(Paths.document, `cache-${computerKey.slice(0, 43)}.json`)
}

export async function readCache(computerKey: string, parse: { conversation(raw: unknown): Conversation | null; item(raw: unknown): ChatItem | null }): Promise<CachedChats> {
  const file = cacheFile(computerKey)
  if (!file.exists) return { conversations: [], chats: {} }
  try {
    const cache = Cache.parse(JSON.parse(await file.text()))
    return {
      conversations: cache.conversations.flatMap((raw) => parse.conversation(raw) ?? []),
      chats: Object.fromEntries(Object.entries(cache.chats).map(([id, chat]) => [id, chat.items.flatMap((raw) => parse.item(raw) ?? [])]))
    }
  } catch {
    return { conversations: [], chats: {} }
  }
}

export async function writeCache(computerKey: string, conversations: readonly Conversation[], chats: Readonly<Record<string, readonly ChatItem[]>>, opened: readonly string[]): Promise<void> {
  const kept = opened.slice(-CACHED_CHATS).filter((id) => chats[id])
  const body = {
    conversations,
    chats: Object.fromEntries(kept.map((id) => [id, { items: chats[id]!.slice(-CACHED_ITEMS) }]))
  }
  await cacheFile(computerKey).write(JSON.stringify(body))
}

export function dropCache(computerKey: string): void {
  const file = cacheFile(computerKey)
  if (file.exists) file.delete()
}

// Unsent chat drafts, kept per paired computer so one computer's uploaded attachments never cross
// to another. Corrupt or expired files fall back quietly to empty.
function draftsFile(computerKey: string): File {
  return new File(Paths.document, `drafts-${computerKey.slice(0, 43)}.json`)
}

export async function readDrafts(computerKey: string, now = Date.now()): Promise<StoredDrafts> {
  try {
    const file = draftsFile(computerKey)
    if (!file.exists) return {}
    return parseStoredDrafts(await file.text(), now)
  } catch {
    return {}
  }
}

export async function writeDrafts(computerKey: string, drafts: Readonly<Record<string, StoredDraft>>, now = Date.now()): Promise<void> {
  const body = serializeStoredDrafts(drafts, now)
  if (!body) {
    dropDrafts(computerKey)
    return
  }
  await draftsFile(computerKey).write(body)
}

export function dropDrafts(computerKey: string): void {
  try {
    const file = draftsFile(computerKey)
    if (file.exists) file.delete()
  } catch {}
}
