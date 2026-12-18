import { describe, expect, it } from 'vitest'
import {
  DRAFT_TTL_MS, MAX_DRAFT_TEXT_CHARS, MAX_DRAFTS_BYTES, MAX_STORED_DRAFTS,
  mergeRestoredDrafts, parseStoredDrafts, serializeStoredDrafts, type StoredDrafts
} from './chat-drafts'

const now = 1_760_000_000_000

describe('mobile chat drafts', () => {
  it('round-trips text, uploaded images, uploaded files, and valid references', () => {
    const drafts: StoredDrafts = {
      c1: {
        text: '请看 @src/app.ts 里的改动',
        images: [{ id: 'img-1', width: 640, height: 480 }],
        files: [{ path: '/uploads/spec.pdf', name: 'spec.pdf', size: 1200 }],
        references: [{ start: 3, end: 14, target: { kind: 'file', path: '/w/src/app.ts', relative: 'src/app.ts' } }],
        updatedAt: now - 1_000
      }
    }
    const serialized = serializeStoredDrafts(drafts, now)
    expect(serialized).not.toBe('')
    expect(parseStoredDrafts(serialized, now)).toEqual(drafts)
  })

  it('drops expired drafts and returns empty serialization when none remain', () => {
    const drafts: StoredDrafts = {
      fresh: { text: 'keep me', images: [], updatedAt: now - DRAFT_TTL_MS + 1_000 },
      stale: { text: 'too old', images: [], updatedAt: now - DRAFT_TTL_MS - 1 }
    }
    const parsed = parseStoredDrafts(serializeStoredDrafts(drafts, now), now)
    expect(Object.keys(parsed)).toEqual(['fresh'])
    expect(serializeStoredDrafts({ stale: drafts.stale! }, now)).toBe('')
  })

  it('caps stored draft count, text length, out-of-range references, and total byte budget', () => {
    const many: StoredDrafts = {}
    for (let i = 0; i < MAX_STORED_DRAFTS + 5; i++) {
      many[`c-${i}`] = { text: `draft ${i}`, images: [], updatedAt: now - (MAX_STORED_DRAFTS + 5 - i) * 1_000 }
    }
    const keptByCount = parseStoredDrafts(serializeStoredDrafts(many, now), now)
    expect(Object.keys(keptByCount)).toHaveLength(MAX_STORED_DRAFTS)
    expect(keptByCount['c-0']).toBeUndefined()
    expect(keptByCount[`c-${MAX_STORED_DRAFTS + 4}`]?.text).toBe(`draft ${MAX_STORED_DRAFTS + 4}`)

    // Enforce total byte budget by dropping the oldest drafts first while keeping the newest ones.
    const big: StoredDrafts = {}
    for (let i = 0; i < 10; i++) {
      big[`big-${i}`] = { text: 'x'.repeat(MAX_DRAFT_TEXT_CHARS + 500), images: [], updatedAt: now - (10 - i) * 1_000 }
    }
    const encoded = serializeStoredDrafts(big, now)
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThanOrEqual(MAX_DRAFTS_BYTES)
    const keptBySize = parseStoredDrafts(encoded, now)
    expect(keptBySize['big-9']?.text).toHaveLength(MAX_DRAFT_TEXT_CHARS)
    expect(keptBySize['big-0']).toBeUndefined()

    // References pointing past truncated text are filtered out cleanly.
    const clipped = parseStoredDrafts(JSON.stringify({
      version: 1,
      drafts: {
        c: {
          text: 'short',
          images: [],
          references: [{ start: 0, end: 99, target: { kind: 'file', path: '/a', relative: 'a' } }],
          updatedAt: now
        }
      }
    }), now)
    expect(clipped.c).toEqual({ text: 'short', images: [], updatedAt: now })
  })

  it('falls back quietly to empty on corrupt JSON and skips malformed entries without losing valid ones', () => {
    expect(parseStoredDrafts('{broken json', now)).toEqual({})
    expect(parseStoredDrafts('[]', now)).toEqual({})
    const mixed = parseStoredDrafts(JSON.stringify({
      version: 1,
      drafts: {
        bad: { text: 123, updatedAt: 'not-a-number' },
        empty: { text: '', images: [], updatedAt: now },
        good: { text: 'still here', images: [{ id: 'bad', width: -1, height: 10 }, { id: 'ok', width: 100, height: 80 }], updatedAt: now }
      }
    }), now)
    expect(mixed).toEqual({
      good: { text: 'still here', images: [{ id: 'ok', width: 100, height: 80 }], updatedAt: now }
    })
  })

  it('merges restored drafts without overwriting conversations already edited or cleared in memory', () => {
    const merged = mergeRestoredDrafts(
      { edited: { text: 'new typing', images: [] } },
      {
        edited: { text: 'old disk text', images: [], updatedAt: now - 5_000 },
        cleared: { text: 'was cleared', images: [], updatedAt: now - 5_000 },
        untouched: { text: 'restored', images: [{ id: 'i1', width: 10, height: 10 }], updatedAt: now - 2_000 }
      },
      new Set(['edited', 'cleared'])
    )
    expect(merged).toEqual({
      edited: { text: 'new typing', images: [] },
      untouched: { text: 'restored', images: [{ id: 'i1', width: 10, height: 10 }] }
    })
  })
})
