import { describe, expect, it } from 'vitest'
import { ChatReference, ChatReferenceTarget, chatReferencesIn, validChatReferences } from './chat-reference'

const reference = { start: 2, end: 10, target: { kind: 'file', path: '/repo/a.ts', relative: 'a.ts' } } as const

describe('chat reference offsets', () => {
  it('keeps only whole, nonoverlapping references inside the message', () => {
    expect(validChatReferences('a a.ts path', [reference, { ...reference, start: 4, end: 8 }, { ...reference, start: 11, end: 12 }])).toEqual([reference])
    expect(ChatReference.safeParse({ ...reference, end: 1 }).success).toBe(false)
  })

  it('rebases references in a quoted body and drops those cut by a slice', () => {
    expect(chatReferencesIn('a a.ts path', 'a.ts path', [reference])).toEqual([{ ...reference, start: 0, end: 8 }])
    expect(chatReferencesIn('a a.ts path', 'path', [reference])).toEqual([])
    expect(chatReferencesIn('a a.ts path', '', [reference])).toEqual([])
  })

  it('keeps the name and size of a file uploaded from a phone', () => {
    const uploaded = { ...reference, target: { ...reference.target, uploaded: { name: 'a.pdf', size: 12 } } }
    expect(ChatReference.parse(uploaded)).toEqual(uploaded)
  })
})

it('keeps where a plugin\'s pasted text came from, and reads one without as before', () => {
  const pasted = { kind: 'file', path: '/a/pasted-1.txt', relative: null, pasted: { lines: 3 } }
  expect(ChatReferenceTarget.parse(pasted)).toEqual(pasted)
  const origin = { plugin: 'acme.tracker', title: 'ABC-1 Login fails', source: 'issues', item: 'ABC-1', url: 'https://tracker.test/ABC-1' }
  expect(ChatReferenceTarget.parse({ ...pasted, pasted: { lines: 3, origin } })).toEqual({ ...pasted, pasted: { lines: 3, origin } })
  expect(ChatReferenceTarget.parse({ ...pasted, pasted: { lines: 3, origin: { plugin: 'acme.tracker', title: 'Context', context: true } } })).toMatchObject({ pasted: { origin: { context: true } } })
  // One a later version writes differently costs the origin, not the reference.
  expect(ChatReferenceTarget.parse({ ...pasted, pasted: { lines: 3, origin: { plugin: 'acme.tracker', title: 'x', url: 'file:///etc' } } })).toEqual(pasted)
})
