import { describe, expect, it } from 'vitest'
import { SourceComment, type SourceUser } from '@antumi/protocol'
import { askable, postedQuestion, replies, wakes, type AskedQuestion, type ReplyPolicy } from './source-question'

const me = { id: 'me', name: 'Me' }
const reporter = { id: 'pm', name: 'PM' }
const lead = { id: 'lead', name: 'Lead' }
const passer = { id: 'passer', name: 'Passer-by' }
const question: AskedQuestion = { askedAt: 1000, reporter, mentions: [reporter] }
const policy: ReplyPolicy = { own: new Set(['c-own']), responders: [lead] }
const reply = (patch: Partial<SourceComment> = {}) => ({ id: 'c-1', createdAt: 2000, authorId: reporter.id, ...patch })

describe('wakes', () => {
  it.each<[string, ReturnType<typeof reply>, AskedQuestion, boolean]>([
    ['the reporter answering', reply(), question, true],
    ['someone the question mentioned', reply({ authorId: 'qa' }), { ...question, mentions: [{ id: 'qa', name: 'QA' }] }, true],
    ['someone the source trusts', reply({ authorId: lead.id }), question, true],
    ['a reporter not mentioned, as when none was known at first', reply(), { ...question, mentions: [] }, true],
    ['a passer-by', reply({ authorId: passer.id }), question, false],
    ['a bot, even as the reporter', reply({ bot: true }), question, false],
    ['Antumi\'s own comment', reply({ id: 'c-own' }), question, false],
    ['a comment from before the question', reply({ createdAt: 999 }), question, false],
    ['a comment in the same instant as the question', reply({ createdAt: 1000 }), question, false],
    ['a comment before the question as the tracker dates it', reply({ createdAt: 1500 }), { ...question, postedAt: 1600 }, false],
    ['a comment no plugin says the author of', reply({ authorId: undefined }), question, false],
    ['no one at all when the reporter is unknown and no one is trusted', reply({ authorId: 'anyone' }), { askedAt: 1000, reporter: null, mentions: [] }, false]
  ])('%s', (_name, comment, asked, expected) => {
    expect(wakes(comment, asked, policy)).toBe(expected)
  })

  it('takes the first waking reply, and tells of one without an author only when none wakes', () => {
    const anonymous = reply({ id: 'c-anon', authorId: undefined })
    expect(replies([reply({ id: 'c-0', authorId: passer.id }), anonymous], question, policy)).toEqual({ wake: null, unattributed: true })
    expect(replies([anonymous, reply({ id: 'c-2' })], question, policy)).toEqual({ wake: reply({ id: 'c-2' }), unattributed: false })
    expect(replies([reply({ id: 'c-own', authorId: undefined }), reply({ id: 'c-bot', authorId: undefined, bot: true })], question, policy)).toEqual({ wake: null, unattributed: false })
  })

  it('keeps the author fields on a comment and parses one without them', () => {
    const base = { id: 'c', author: 'PM', createdAt: 1, updatedAt: null, url: 'https://tracker.test/c', markdown: 'Yes' }
    expect(SourceComment.parse({ ...base, authorId: 'pm', bot: false })).toMatchObject({ authorId: 'pm', bot: false })
    expect(SourceComment.parse(base).authorId).toBeUndefined()
  })
})

describe('askable', () => {
  const asked = (patch: Partial<Parameters<typeof askable>[0]> = {}) => askable({ ownership: 'sole', reporter, viewer: me, assignees: [me], responders: [], ...patch })
  it.each<[string, Partial<Parameters<typeof askable>[0]>, SourceUser[] | string]>([
    ['asks the reporter of the user\'s issue', {}, [reporter]],
    ['asks on an unassigned issue too', { ownership: 'unassigned', assignees: [] }, [reporter]],
    ['asks where whose it is cannot be told', { ownership: 'unknown', viewer: undefined, assignees: undefined }, [reporter]],
    ['asks with no one to mention when only responders may answer', { reporter: null, responders: [lead] }, []],
    ['not on someone else\'s issue', { ownership: 'other', assignees: [{ id: 'qa', name: 'QA' }] }, '事项现在归 QA，不归你，没有在事项上提问'],
    ['not on an issue the user reported', { reporter: me }, '事项是你自己报告的，没有在事项上提问'],
    ['not when no one could answer', { reporter: undefined }, '不知道事项的报告人，也没有设置能唤醒 Agent 的人，没有在事项上提问']
  ])('%s', (_name, patch, expected) => {
    expect(asked(patch)).toEqual(typeof expected === 'string' ? { ask: false, reason: expected } : { ask: true, mentions: expected })
  })
})

describe('postedQuestion', () => {
  const asked = { text: 'Which **browser** shows it?', viewerId: 'me', sentAt: 100_000 }
  it.each<[string, { authorId?: string; createdAt: number; markdown: string }, boolean]>([
    ['finds it as the tracker wrote it back', { authorId: 'me', createdAt: 100_500, markdown: '@PM Which browser shows it?' }, true],
    ['finds it with no author to compare', { createdAt: 100_500, markdown: 'which browser shows it ?' }, true],
    ['allows a tracker clock a little behind', { authorId: 'me', createdAt: 70_000, markdown: 'Which browser shows it?' }, true],
    ['not by someone else', { authorId: 'pm', createdAt: 100_500, markdown: 'Which browser shows it?' }, false],
    ['not from well before it was sent', { authorId: 'me', createdAt: 10_000, markdown: 'Which browser shows it?' }, false],
    ['not with other words', { authorId: 'me', createdAt: 100_500, markdown: 'Which version?' }, false]
  ])('%s', (_name, comment, expected) => {
    expect(postedQuestion(comment, asked)).toBe(expected)
  })

  const rich = { text: '致 PM：Does `user_name` fail on https://app.test/a_b?q=1 & <b> too? cc @\u200balice', viewerId: 'me', sentAt: 100_000 }
  it.each<[string, string, boolean]>([
    ['as sent', rich.text, true],
    ['with escaped Markdown', '致 PM：Does `user\\_name` fail on https://app.test/a\\_b?q=1 \\& \\<b\\> too? cc @alice', true],
    ['with a bare address made a link', '致 PM：Does `user_name` fail on [https://app.test/a_b?q=1](https://app.test/a_b?q=1) & <b> too? cc @\u200balice', true],
    ['with an address in angle brackets', '致 PM：Does `user_name` fail on <https://app.test/a_b?q=1> & <b> too? cc @alice', true],
    ['as HTML with entities', '<p>致 PM：Does <code>user_name</code> fail on <a href="https://app.test/a_b?q=1">https://app.test/a_b?q=1</a> &amp; &lt;b&gt; too? cc <a href="/alice">@alice</a></p>', true],
    ['with numeric entities and no zero-width space', '致 PM：Does `user&#95;name` fail on https://app.test/a_b?q=1 &#x26; <b> too? cc @alice', true],
    ['not with words changed', '致 PM：Does `user_name` work on https://app.test/a_b?q=1 & <b> too?', false]
  ])('finds a question the tracker gave back %s', (_name, markdown, expected) => {
    expect(postedQuestion({ authorId: 'me', createdAt: 100_500, markdown }, rich)).toBe(expected)
  })
})
