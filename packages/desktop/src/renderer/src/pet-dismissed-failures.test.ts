import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conversation, WorkFailureNotice } from '@antumi/protocol'
import {
  conversationFailureKeys,
  crashFailureKey,
  createDismissedPetFailuresStore,
  DESKTOP_PET_DISMISSED_FAILURES_KEY,
  dismissConversationFailure,
  dismissPetFailures,
  followDismissedPetFailures,
  MAIN_DISMISSED_FAILURES_KEY,
  resetDismissedPetFailures,
  useDismissedPetFailures,
  workFailureKey,
  type LockProvider,
  type StorageEventLike,
  type StorageLike
} from './pet-dismissed-failures'

const chat = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id, title: id, titleLocked: false, agent: 'claude', workspacePath: '/w', projectPaths: [],
  managedWorkspace: true, sessionId: null, createdAt: 1, updatedAt: 1, lastExit: null, taskId: null, ...patch
})

function createSharedStorage() {
  const data = new Map<string, string>()
  const listeners = new Map<string, Set<(event: StorageEventLike) => void>>()
  const notifyOthers = (source: string, key: string | null) => {
    for (const [id, set] of listeners) {
      if (id === source) continue
      for (const fn of set) fn({ key })
    }
  }
  const storageFor = (source: string): StorageLike => ({
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
      notifyOthers(source, key)
    }
  })
  const listenFor = (source: string) => (listener: (event: StorageEventLike) => void) => {
    let set = listeners.get(source)
    if (!set) {
      set = new Set()
      listeners.set(source, set)
    }
    set.add(listener)
    return () => set?.delete(listener)
  }
  return { data, storageFor, listenFor }
}

function createSerializedLockProvider(hooks?: {
  onEnter?: (name: string, attempt: number) => Promise<void> | void
}): LockProvider {
  const queues = new Map<string, Promise<void>>()
  let attempts = 0
  return {
    request: async (name, callback) => {
      const attempt = ++attempts
      const previous = queues.get(name) ?? Promise.resolve()
      let release = () => {}
      const gate = new Promise<void>((resolve) => { release = resolve })
      queues.set(name, previous.then(() => gate))
      await previous
      try {
        await hooks?.onEnter?.(name, attempt)
        return await callback()
      } finally {
        release()
      }
    }
  }
}

function stubStorage() {
  const data = new Map<string, string>()
  const storage: Storage = {
    get length() { return data.size },
    clear: () => { data.clear() },
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => { data.delete(key) },
    setItem: (key, value) => { data.set(key, value) }
  }
  vi.stubGlobal('localStorage', storage)
  return { data, storage }
}

beforeEach(() => {
  stubStorage()
  resetDismissedPetFailures()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('pet dismissed failures', () => {
  it('builds distinct failure keys for crashes, exit updates and live work failures', () => {
    const clean = chat('a', { sessionId: 's', lastExit: { code: 1, at: 10 } })
    const zero = chat('a', { sessionId: null, lastExit: { code: 0, at: 10 } })
    const firstCrash = chat('a', { sessionId: null, lastExit: { code: 1, at: 10 } })
    const secondCrash = chat('a', { sessionId: null, lastExit: { code: 1, at: 25 } })
    const wf: WorkFailureNotice = { id: 'wf-1', conversationId: 'a', kind: 'turn' }

    expect(crashFailureKey(clean)).toBeNull()
    expect(crashFailureKey(zero)).toBeNull()
    expect(crashFailureKey(firstCrash)).toBe('crash:a:10:1')
    expect(crashFailureKey(secondCrash)).toBe('crash:a:25:1')
    expect(crashFailureKey(firstCrash)).not.toBe(crashFailureKey(secondCrash))
    expect(workFailureKey(wf, 'a')).toBe('work:wf-1')
    expect(workFailureKey(wf, 'b')).toBeNull()
    expect(conversationFailureKeys(firstCrash, wf)).toEqual(['crash:a:10:1', 'work:wf-1'])
  })

  it('persists dismissals across reloads, merges concurrent writes and caps stored history', async () => {
    const crashed = chat('a', { lastExit: { code: 2, at: 100 } })
    const wf: WorkFailureNotice = { id: 'wf-9', conversationId: 'a', kind: 'turn' }
    await dismissConversationFailure(crashed, wf)

    expect([...useDismissedPetFailures.getState().keys]).toEqual(['crash:a:100:2', 'work:wf-9'])
    expect(JSON.parse(localStorage.getItem(MAIN_DISMISSED_FAILURES_KEY) ?? '[]')).toEqual(['crash:a:100:2', 'work:wf-9'])

    // Simulate another writer adding to the same slot before this window writes its next dismissal.
    localStorage.setItem(MAIN_DISMISSED_FAILURES_KEY, JSON.stringify(['crash:a:100:2', 'work:wf-9', 'crash:other:50:1']))
    await dismissPetFailures(['crash:b:200:1'])
    expect(useDismissedPetFailures.getState().keys.has('crash:other:50:1')).toBe(true)
    expect(useDismissedPetFailures.getState().keys.has('crash:b:200:1')).toBe(true)

    // Cap stored keys per slot to prevent unbounded localStorage growth.
    const bulk = Array.from({ length: 240 }, (_, i) => `crash:bulk:${i}:1`)
    await dismissPetFailures(bulk)
    const stored: string[] = JSON.parse(localStorage.getItem(MAIN_DISMISSED_FAILURES_KEY) ?? '[]')
    expect(stored).toHaveLength(200)
    expect(stored[stored.length - 1]).toBe('crash:bulk:239:1')
    expect(stored.includes('crash:bulk:0:1')).toBe(false)
  })

  it('preserves both dismissals when main window and standalone desktop pet dismiss concurrently, across sync and reopen', async () => {
    const shared = createSharedStorage()
    // Even without Web Locks (for example restricted file:// opaque origins), dedicated per-window
    // storage slots ensure concurrent writes from main and desktop-pet never overwrite each other.
    const mainWin = createDismissedPetFailuresStore({
      slot: () => 'main',
      storage: () => shared.storageFor('main'),
      locks: () => undefined,
      listenStorage: shared.listenFor('main')
    })
    const petWin = createDismissedPetFailuresStore({
      slot: () => 'desktop-pet',
      storage: () => shared.storageFor('pet'),
      locks: () => undefined,
      listenStorage: shared.listenFor('pet')
    })
    const stopMain = mainWin.follow()
    const stopPet = petWin.follow()

    await Promise.all([
      mainWin.dismiss(['crash:conv-a:10:1']),
      petWin.dismiss(['crash:conv-b:20:2'])
    ])

    expect([...mainWin.useStore.getState().keys].sort()).toEqual(['crash:conv-a:10:1', 'crash:conv-b:20:2'])
    expect([...petWin.useStore.getState().keys].sort()).toEqual(['crash:conv-a:10:1', 'crash:conv-b:20:2'])
    expect(JSON.parse(shared.data.get(MAIN_DISMISSED_FAILURES_KEY) ?? '[]')).toEqual(['crash:conv-a:10:1'])
    expect(JSON.parse(shared.data.get(DESKTOP_PET_DISMISSED_FAILURES_KEY) ?? '[]')).toEqual(['crash:conv-b:20:2'])

    stopMain()
    stopPet()

    // Reopening either window cold-loads both persisted dismissals from shared storage.
    const reopenedMain = createDismissedPetFailuresStore({
      slot: () => 'main',
      storage: () => shared.storageFor('reopened-main'),
      locks: () => undefined
    })
    const reopenedPet = createDismissedPetFailuresStore({
      slot: () => 'desktop-pet',
      storage: () => shared.storageFor('reopened-pet'),
      locks: () => undefined
    })
    expect([...reopenedMain.useStore.getState().keys].sort()).toEqual(['crash:conv-a:10:1', 'crash:conv-b:20:2'])
    expect([...reopenedPet.useStore.getState().keys].sort()).toEqual(['crash:conv-a:10:1', 'crash:conv-b:20:2'])
  })

  it('serializes concurrent same-slot writers via LockProvider without losing pending dismissals during intervening storage events', async () => {
    const shared = createSharedStorage()
    let releaseFirstLock = () => {}
    const firstLockEntered = new Promise<void>((resolve) => {
      releaseFirstLock = resolve
    })
    let allowFirstFinish = () => {}
    const firstCanFinish = new Promise<void>((resolve) => {
      allowFirstFinish = resolve
    })
    const locks = createSerializedLockProvider({
      onEnter: async (_name, attempt) => {
        if (attempt === 1) {
          releaseFirstLock()
          await firstCanFinish
        }
      }
    })

    const win1 = createDismissedPetFailuresStore({
      slot: () => 'main',
      storage: () => shared.storageFor('w1'),
      locks: () => locks,
      listenStorage: shared.listenFor('w1')
    })
    const win2 = createDismissedPetFailuresStore({
      slot: () => 'main',
      storage: () => shared.storageFor('w2'),
      locks: () => locks,
      listenStorage: shared.listenFor('w2')
    })
    const stop1 = win1.follow()
    const stop2 = win2.follow()

    const p1 = win1.dismiss(['crash:first:1:1'])
    await firstLockEntered
    // Window 2 dismisses a different failure while Window 1 still holds the lock.
    const p2 = win2.dismiss(['crash:second:2:1'])
    expect(win2.useStore.getState().keys.has('crash:second:2:1')).toBe(true)

    // Window 1 writes and broadcasts a storage event before Window 2 acquires the lock;
    // Window 2 must retain its pending key and append it once it enters the critical section.
    allowFirstFinish()
    await Promise.all([p1, p2])

    expect([...win1.useStore.getState().keys].sort()).toEqual(['crash:first:1:1', 'crash:second:2:1'])
    expect([...win2.useStore.getState().keys].sort()).toEqual(['crash:first:1:1', 'crash:second:2:1'])
    expect(JSON.parse(shared.data.get(MAIN_DISMISSED_FAILURES_KEY) ?? '[]')).toEqual(['crash:first:1:1', 'crash:second:2:1'])

    stop1()
    stop2()

    const reopened = createDismissedPetFailuresStore({
      slot: () => 'main',
      storage: () => shared.storageFor('reopened'),
      locks: () => locks
    })
    expect([...reopened.useStore.getState().keys].sort()).toEqual(['crash:first:1:1', 'crash:second:2:1'])
  })

  it('falls back cleanly when LockManager rejects acquisition and preserves dismissals when storage throws', async () => {
    const shared = createSharedStorage()
    const deniedLocks: LockProvider = {
      request: () => Promise.reject(new Error('SecurityError'))
    }
    const store = createDismissedPetFailuresStore({
      slot: () => 'main',
      storage: () => shared.storageFor('w'),
      locks: () => deniedLocks
    })
    await store.dismiss(['crash:fallback:1:1'])
    expect(JSON.parse(shared.data.get(MAIN_DISMISSED_FAILURES_KEY) ?? '[]')).toEqual(['crash:fallback:1:1'])

    const throwingStorage: StorageLike = {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError') }
    }
    const memStore = createDismissedPetFailuresStore({
      slot: () => 'main',
      storage: () => throwingStorage,
      locks: () => undefined
    })
    await memStore.dismiss(['crash:mem:2:1'])
    expect(memStore.useStore.getState().keys.has('crash:mem:2:1')).toBe(true)
  })

  it('syncs dismissals from storage events across both storage slots', () => {
    let listener: ((event: StorageEvent) => void) | null = null
    const remove = vi.fn()
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: (event: StorageEvent) => void) => {
        if (type === 'storage') listener = fn
      },
      removeEventListener: remove
    })

    const stop = followDismissedPetFailures()
    expect(listener).not.toBeNull()

    localStorage.setItem(DESKTOP_PET_DISMISSED_FAILURES_KEY, JSON.stringify(['crash:synced:42:1']))
    if (listener) Reflect.apply(listener, null, [{ key: 'unrelated' }])
    expect(useDismissedPetFailures.getState().keys.has('crash:synced:42:1')).toBe(false)

    if (listener) Reflect.apply(listener, null, [{ key: DESKTOP_PET_DISMISSED_FAILURES_KEY }])
    expect(useDismissedPetFailures.getState().keys.has('crash:synced:42:1')).toBe(true)

    localStorage.clear()
    if (listener) Reflect.apply(listener, null, [{ key: null }])
    expect(useDismissedPetFailures.getState().keys.size).toBe(0)

    stop()
    expect(remove).toHaveBeenCalledOnce()
  })
})
