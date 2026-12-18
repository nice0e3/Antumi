import { conversationCrashed, type Conversation, type WorkFailureNotice } from '@antumi/protocol'
import { create, type StoreApi, type UseBoundStore } from 'zustand'

export const MAIN_DISMISSED_FAILURES_KEY = 'antumi.petDismissedFailures'
export const DESKTOP_PET_DISMISSED_FAILURES_KEY = 'antumi.petDismissedFailures.desktop-pet'
const ALL_STORAGE_KEYS = [MAIN_DISMISSED_FAILURES_KEY, DESKTOP_PET_DISMISSED_FAILURES_KEY] as const
const MAX_DISMISSED_FAILURES_PER_SLOT = 200

export type FailureStorageSlot = 'main' | 'desktop-pet'

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>
export type LockProvider = {
  request(name: string, callback: () => void | Promise<void>): Promise<unknown>
}
export type StorageEventLike = { key: string | null }
export type StorageSubscriber = (listener: (event: StorageEventLike) => void) => () => void

export function crashFailureKey(conversation: Conversation): string | null {
  if (!conversationCrashed(conversation)) return null
  return `crash:${conversation.id}:${conversation.lastExit?.at ?? conversation.updatedAt}:${conversation.lastExit?.code ?? 'x'}`
}

export function workFailureKey(workFailure: WorkFailureNotice | null | undefined, conversationId: string): string | null {
  if (!workFailure || workFailure.conversationId !== conversationId) return null
  return `work:${workFailure.id}`
}

export function conversationFailureKeys(conversation: Conversation, workFailure?: WorkFailureNotice | null): string[] {
  const keys: string[] = []
  const crash = crashFailureKey(conversation)
  if (crash) keys.push(crash)
  const live = workFailureKey(workFailure, conversation.id)
  if (live) keys.push(live)
  return keys
}

function slotStorageKey(slot: FailureStorageSlot): string {
  return slot === 'desktop-pet' ? DESKTOP_PET_DISMISSED_FAILURES_KEY : MAIN_DISMISSED_FAILURES_KEY
}

function readSlotKeys(storage: StorageLike | undefined, storageKey: string): string[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(storageKey)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const valid = parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    return valid.slice(-MAX_DISMISSED_FAILURES_PER_SLOT)
  } catch {
    return []
  }
}

function readAllStoredKeys(storage: StorageLike | undefined): string[] {
  const merged = new Set<string>()
  for (const storageKey of ALL_STORAGE_KEYS) {
    for (const key of readSlotKeys(storage, storageKey)) merged.add(key)
  }
  return [...merged]
}

function mergeSlotKeys(existing: readonly string[], incoming: readonly string[]): string[] {
  const next = new Set(existing)
  for (const key of incoming) {
    if (!key) continue
    next.delete(key)
    next.add(key)
  }
  return [...next].slice(-MAX_DISMISSED_FAILURES_PER_SLOT)
}

function unionKeys(...groups: ReadonlyArray<Iterable<string>>): Set<string> {
  const result = new Set<string>()
  for (const group of groups) {
    for (const key of group) {
      if (key.length > 0) result.add(key)
    }
  }
  return result
}

function detectWindowSlot(): FailureStorageSlot {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.window === 'desktop-pet') {
    return 'desktop-pet'
  }
  if (typeof location !== 'undefined' && location.hash === '#desktop-pet') {
    return 'desktop-pet'
  }
  return 'main'
}

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function' && typeof localStorage.setItem === 'function'
      ? localStorage
      : undefined
  } catch {
    return undefined
  }
}

function defaultLocks(): LockProvider | undefined {
  try {
    if (typeof navigator === 'undefined') return undefined
    const locks = navigator.locks
    return locks && typeof locks.request === 'function' ? locks : undefined
  } catch {
    return undefined
  }
}

function defaultListenStorage(listener: (event: StorageEventLike) => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {}
  const onStorage = (event: StorageEvent) => listener({ key: event.key })
  window.addEventListener('storage', onStorage)
  return () => window.removeEventListener('storage', onStorage)
}

export type DismissedPetFailuresStore = {
  useStore: UseBoundStore<StoreApi<{ keys: ReadonlySet<string> }>>
  dismiss(keys: readonly string[]): Promise<void>
  dismissConversation(conversation: Conversation, workFailure?: WorkFailureNotice | null): Promise<void>
  follow(): () => void
  resetLocalStateForTesting(): void
}

// Each window kind writes to its own localStorage slot so main and #desktop-pet never overwrite
// each other even when Web Locks is restricted on file:// opaque origins, while same-slot writers
// are serialized through Web Locks (or a local promise chain fallback). Reads union every slot.
export function createDismissedPetFailuresStore(options: {
  slot?: () => FailureStorageSlot
  storage?: () => StorageLike | undefined
  locks?: () => LockProvider | undefined
  listenStorage?: StorageSubscriber
} = {}): DismissedPetFailuresStore {
  const getSlot = options.slot ?? detectWindowSlot
  const getStorage = options.storage ?? defaultStorage
  const getLocks = options.locks ?? defaultLocks
  const listenStorage = options.listenStorage ?? defaultListenStorage

  const pending = new Set<string>()
  const memoryOnly = new Set<string>()
  let writeChain: Promise<void> = Promise.resolve()

  const useStore = create<{ keys: ReadonlySet<string> }>()(() => ({
    keys: new Set(readAllStoredKeys(getStorage()))
  }))

  const syncFromStorage = () => {
    useStore.setState({ keys: unionKeys(readAllStoredKeys(getStorage()), pending, memoryOnly) })
  }

  const runSerialized = async (lockName: string, task: () => void | Promise<void>): Promise<void> => {
    const locks = getLocks()
    if (locks) {
      let ran = false
      try {
        await locks.request(lockName, async () => {
          ran = true
          await task()
        })
        return
      } catch {
        // Fall back only when LockManager rejects acquisition (for example SecurityError on opaque file://).
        if (ran) return
      }
    }
    await task()
  }

  const flushPending = (): Promise<void> => {
    const next = writeChain.then(async () => {
      while (pending.size > 0) {
        const storageKey = slotStorageKey(getSlot())
        const batch = [...pending]
        await runSerialized(storageKey, () => {
          const storage = getStorage()
          const currentSlot = readSlotKeys(storage, storageKey)
          const mergedSlot = mergeSlotKeys(currentSlot, batch)
          let persisted = false
          if (storage) {
            try {
              storage.setItem(storageKey, JSON.stringify(mergedSlot))
              persisted = true
            } catch {
              // Storage full or unavailable: keep this batch in memory for the current session.
            }
          }
          for (const key of batch) {
            pending.delete(key)
            if (!persisted) memoryOnly.add(key)
          }
          useStore.setState({
            keys: unionKeys(readAllStoredKeys(storage), mergedSlot, pending, memoryOnly)
          })
        })
      }
    })
    writeChain = next.catch(() => {})
    return next
  }

  const dismiss = (keys: readonly string[]): Promise<void> => {
    const current = useStore.getState().keys
    const fresh = keys.filter((key) => key.length > 0 && !current.has(key) && !pending.has(key))
    if (fresh.length === 0) return writeChain
    for (const key of fresh) pending.add(key)
    useStore.setState({ keys: unionKeys(current, fresh) })
    return flushPending()
  }

  const dismissConversation = (conversation: Conversation, workFailure?: WorkFailureNotice | null): Promise<void> => {
    const keys = conversationFailureKeys(conversation, workFailure)
    return keys.length > 0 ? dismiss(keys) : writeChain
  }

  const follow = (): () => void => listenStorage((event) => {
    if (event.key !== null && !ALL_STORAGE_KEYS.some((key) => key === event.key)) return
    syncFromStorage()
  })

  const resetLocalStateForTesting = () => {
    pending.clear()
    memoryOnly.clear()
    writeChain = Promise.resolve()
    useStore.setState({ keys: new Set(readAllStoredKeys(getStorage())) }, true)
  }

  return { useStore, dismiss, dismissConversation, follow, resetLocalStateForTesting }
}

const defaultStore = createDismissedPetFailuresStore()

export const useDismissedPetFailures = defaultStore.useStore

export function dismissPetFailures(keys: readonly string[]): Promise<void> {
  return defaultStore.dismiss(keys)
}

export function dismissConversationFailure(conversation: Conversation, workFailure?: WorkFailureNotice | null): Promise<void> {
  return defaultStore.dismissConversation(conversation, workFailure)
}

// Keep dismissed failure keys synchronized across the main window and standalone desktop pet window.
export function followDismissedPetFailures(): () => void {
  return defaultStore.follow()
}

export function resetDismissedPetFailures(): void {
  defaultStore.resetLocalStateForTesting()
}
