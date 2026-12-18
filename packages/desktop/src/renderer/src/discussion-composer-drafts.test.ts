import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StateCreator } from 'zustand'
import { createRpcClient, Discussion, type RpcConnection } from '@antumi/protocol'

vi.hoisted(() => {
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('window', { antumi: undefined, matchMedia, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', matchMedia)
  vi.stubGlobal('navigator', { userAgent: 'Mac', platform: 'MacIntel' })
})

vi.mock('zustand', async (importOriginal) => {
  const zustand = await importOriginal<typeof import('zustand')>()
  return {
    ...zustand,
    create: <T>() => (initializer: StateCreator<T>) => {
      const store = zustand.create(initializer)
      return Object.assign((selector: (state: T) => unknown) => selector(store.getState()), store)
    }
  }
})

import { DiscussionView } from './components/DiscussionView'
import { useCore } from './core-store'
import { discussionComposerDraft, EMPTY_DISCUSSION_DRAFT, saveDiscussionComposerDraft, sendDiscussionDraft, uploadDiscussionDraft, useDiscussionComposer } from './discussion-composer-drafts'
import { setLocale } from './i18n'

const IMAGE = { id: `${'a'.repeat(64)}.png`, width: 640, height: 480 }
const TEXT_FILE = { id: `${'b'.repeat(64)}.discussion-text`, name: 'spec.md' }

const connection = (features: readonly string[]): RpcConnection => ({
  ...createRpcClient(() => {}),
  features,
  close() {},
  closed: Promise.resolve()
})

beforeEach(() => {
  setLocale('zh-CN')
})

afterEach(() => {
  saveDiscussionComposerDraft('disc-1', EMPTY_DISCUSSION_DRAFT)
  saveDiscussionComposerDraft('disc-2', EMPTY_DISCUSSION_DRAFT)
})

describe('discussion composer drafts', () => {
  it('isolates text, topic mode, and attachments per discussion and clears when empty', () => {
    saveDiscussionComposerDraft('disc-1', {
      text: '先对齐接口方案',
      asTopic: true,
      images: [IMAGE],
      files: [TEXT_FILE]
    })
    saveDiscussionComposerDraft('disc-2', {
      text: '另一个群聊草稿',
      asTopic: false,
      images: [],
      files: []
    })

    expect(discussionComposerDraft('disc-1')).toEqual({
      text: '先对齐接口方案',
      asTopic: true,
      images: [IMAGE],
      files: [TEXT_FILE]
    })
    expect(discussionComposerDraft('disc-2').text).toBe('另一个群聊草稿')
    expect(discussionComposerDraft('missing')).toEqual(EMPTY_DISCUSSION_DRAFT)

    saveDiscussionComposerDraft('disc-1', EMPTY_DISCUSSION_DRAFT)
    expect(discussionComposerDraft('disc-1')).toEqual(EMPTY_DISCUSSION_DRAFT)
    expect(discussionComposerDraft('disc-2').text).toBe('另一个群聊草稿')
  })

  it('keeps an in-flight send unique and preserves text typed before it finishes', async () => {
    const draft = { text: ' first ', asTopic: true, images: [IMAGE], files: [TEXT_FILE] }
    saveDiscussionComposerDraft('disc-1', draft)
    const result = Promise.withResolvers<boolean>()
    const send = vi.fn(() => result.promise)
    const pending = sendDiscussionDraft('disc-1', discussionComposerDraft('disc-1'), send)

    expect(useDiscussionComposer.getState().sending.has('disc-1')).toBe(true)
    await sendDiscussionDraft('disc-1', discussionComposerDraft('disc-1'), send)
    expect(send).toHaveBeenCalledTimes(1)
    saveDiscussionComposerDraft('disc-1', { ...draft, text: 'next message' })
    result.resolve(true)
    await pending

    expect(useDiscussionComposer.getState().sending.has('disc-1')).toBe(false)
    expect(discussionComposerDraft('disc-1')).toEqual({ ...EMPTY_DISCUSSION_DRAFT, text: 'next message' })
  })

  it('keeps the exact draft after a failed send and clears it after a successful retry', async () => {
    const draft = { text: ' first ', asTopic: true, images: [IMAGE], files: [TEXT_FILE] }
    saveDiscussionComposerDraft('disc-1', draft)
    await sendDiscussionDraft('disc-1', discussionComposerDraft('disc-1'), async () => null)
    expect(discussionComposerDraft('disc-1')).toEqual(draft)
    await sendDiscussionDraft('disc-1', discussionComposerDraft('disc-1'), async () => true)
    expect(discussionComposerDraft('disc-1')).toEqual(EMPTY_DISCUSSION_DRAFT)
  })

  it('blocks sending while an attachment upload is pending across mounts', async () => {
    const draft = { ...EMPTY_DISCUSSION_DRAFT, text: 'with attachment' }
    saveDiscussionComposerDraft('disc-1', draft)
    const result = Promise.withResolvers<void>()
    const pending = uploadDiscussionDraft('disc-1', () => result.promise)
    const send = vi.fn(async () => true)
    await sendDiscussionDraft('disc-1', discussionComposerDraft('disc-1'), send)
    expect(send).not.toHaveBeenCalled()
    result.resolve()
    await pending
    expect(useDiscussionComposer.getState().uploading.has('disc-1')).toBe(false)
  })

  it('restores persisted drafts and ignores corrupt entries after module reload', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value)
    })
    try {
      localStorage.setItem('antumi.discussion-composer-drafts', JSON.stringify({
        'disc-reloaded': { text: '切走再切回还在', asTopic: true, images: [IMAGE], files: [TEXT_FILE] },
        'disc-empty': { text: '', asTopic: false, images: [], files: [] },
        corrupt: { text: 42 }
      }))
      vi.resetModules()
      const reloaded = await import('./discussion-composer-drafts')
      expect(reloaded.discussionComposerDraft('disc-reloaded')).toEqual({
        text: '切走再切回还在',
        asTopic: true,
        images: [IMAGE],
        files: [TEXT_FILE]
      })
      expect(reloaded.discussionComposerDraft('disc-empty')).toEqual(reloaded.EMPTY_DISCUSSION_DRAFT)
      reloaded.saveDiscussionComposerDraft('disc-reloaded', reloaded.EMPTY_DISCUSSION_DRAFT)
    } finally {
      vi.stubGlobal('localStorage', undefined)
    }
  })

  it('hydrates DiscussionView composer with the saved draft on mount', () => {
    const member1 = '44444444-4444-4444-8444-444444444444'
    const member2 = '55555555-5555-4555-8555-555555555555'
    const discussion = Discussion.parse({
      id: '11111111-1111-4111-8111-111111111111',
      title: '架构评审群聊',
      topic: '确认草稿持久化边界',
      projectPaths: ['/repo'],
      members: [
        { id: member1, name: '甲', agent: 'claude', model: null, effort: null, role: '', status: 'idle', conversationId: '22222222-2222-4222-8222-222222222222' },
        { id: member2, name: '乙', agent: 'codex', model: null, effort: null, role: '', status: 'idle', conversationId: '33333333-3333-4333-8333-333333333333' }
      ],
      chairId: member1,
      anonymous: false,
      state: 'done',
      step: 'summary',
      round: 1,
      lastRound: 1,
      maxRounds: 3,
      pinnedAt: null,
      createdAt: 1,
      updatedAt: 2
    })
    useCore.setState({
      ...useCore.getInitialState(),
      rpc: connection(['discussion-topics', 'discussion-attachments']),
      discussions: { [discussion.id]: discussion }
    }, true)
    saveDiscussionComposerDraft(discussion.id, {
      text: '补充第二轮待讨论问题',
      asTopic: true,
      images: [],
      files: [TEXT_FILE]
    })

    const html = renderToStaticMarkup(createElement(DiscussionView, { id: discussion.id }))
    expect(html).toContain('补充第二轮待讨论问题')
    expect(html).toContain('spec.md')
    expect(html).toMatch(/aria-checked="true"[^>]*>新议题/)

    saveDiscussionComposerDraft(discussion.id, EMPTY_DISCUSSION_DRAFT)
  })

  it('debounces localStorage writes for rapid text edits, flushes on unload/hide, and writes immediately on mode/attachment/clear changes', async () => {
    vi.useFakeTimers()
    const stored = new Map<string, string>()
    const setItem = vi.fn((key: string, value: string) => { stored.set(key, value) })
    const winListeners = new Map<string, Set<() => void>>()
    const docListeners = new Map<string, Set<() => void>>()
    let visibilityState = 'visible'
    const previousWindow = globalThis.window
    const previousDocument = globalThis.document
    const previousStorage = globalThis.localStorage

    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem
    })
    vi.stubGlobal('window', {
      ...previousWindow,
      addEventListener: (type: string, listener: () => void) => {
        let bucket = winListeners.get(type)
        if (!bucket) { bucket = new Set(); winListeners.set(type, bucket) }
        bucket.add(listener)
      },
      removeEventListener: (type: string, listener: () => void) => {
        winListeners.get(type)?.delete(listener)
      }
    })
    vi.stubGlobal('document', {
      get visibilityState() { return visibilityState },
      addEventListener: (type: string, listener: () => void) => {
        let bucket = docListeners.get(type)
        if (!bucket) { bucket = new Set(); docListeners.set(type, bucket) }
        bucket.add(listener)
      },
      removeEventListener: (type: string, listener: () => void) => {
        docListeners.get(type)?.delete(listener)
      }
    })

    try {
      vi.resetModules()
      const drafts = await import('./discussion-composer-drafts')

      // Rapid text-only edits update memory synchronously but coalesce localStorage writes.
      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '你' })
      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '你好' })
      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '你好世界' })
      expect(drafts.discussionComposerDraft('disc-fast').text).toBe('你好世界')
      expect(setItem).not.toHaveBeenCalled()

      vi.advanceTimersByTime(250)
      expect(setItem).toHaveBeenCalledTimes(1)
      expect(stored.get('antumi.discussion-composer-drafts')).toContain('你好世界')

      // Flushing or hiding the page with no pending timer is a no-op.
      drafts.flushDiscussionComposerDrafts()
      visibilityState = 'hidden'
      for (const listener of docListeners.get('visibilitychange') ?? []) listener()
      expect(setItem).toHaveBeenCalledTimes(1)

      // pagehide flushes a pending debounced edit immediately and cancels its timer.
      visibilityState = 'visible'
      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '刷新前内容' })
      expect(setItem).toHaveBeenCalledTimes(1)
      for (const listener of winListeners.get('pagehide') ?? []) listener()
      expect(setItem).toHaveBeenCalledTimes(2)
      expect(stored.get('antumi.discussion-composer-drafts')).toContain('刷新前内容')
      vi.advanceTimersByTime(500)
      expect(setItem).toHaveBeenCalledTimes(2)

      // visibilitychange(hidden) also flushes a pending debounced edit.
      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '切后台内容' })
      visibilityState = 'hidden'
      for (const listener of docListeners.get('visibilitychange') ?? []) listener()
      expect(setItem).toHaveBeenCalledTimes(3)
      expect(stored.get('antumi.discussion-composer-drafts')).toContain('切后台内容')

      // Switching topic mode, attaching files, or clearing writes immediately and cancels any pending timer.
      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '挂起文本' })
      expect(setItem).toHaveBeenCalledTimes(3)
      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '挂起文本', asTopic: true })
      expect(setItem).toHaveBeenCalledTimes(4)
      vi.advanceTimersByTime(500)
      expect(setItem).toHaveBeenCalledTimes(4)

      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.EMPTY_DISCUSSION_DRAFT, text: '挂起文本', asTopic: true, files: [TEXT_FILE] })
      expect(setItem).toHaveBeenCalledTimes(5)

      drafts.saveDiscussionComposerDraft('disc-fast', { ...drafts.discussionComposerDraft('disc-fast'), text: '待清空' })
      expect(setItem).toHaveBeenCalledTimes(5)
      drafts.saveDiscussionComposerDraft('disc-fast', drafts.EMPTY_DISCUSSION_DRAFT)
      expect(setItem).toHaveBeenCalledTimes(6)
      expect(stored.get('antumi.discussion-composer-drafts')).toBe('{}')
      vi.advanceTimersByTime(500)
      expect(setItem).toHaveBeenCalledTimes(6)
    } finally {
      vi.useRealTimers()
      vi.stubGlobal('window', previousWindow)
      vi.stubGlobal('document', previousDocument)
      vi.stubGlobal('localStorage', previousStorage)
    }
  })
})
