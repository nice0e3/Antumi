import { describe, expect, it } from 'vitest'
import { EMPTY_WRITEBACK, NO_WRITEBACK_OPTIONS } from '@antumi/protocol'
import { rebaseWritebackDraft, type WritebackDraft } from './source-writeback-draft'

const lead = { id: 'lead', name: 'Lead' }
const qa = { id: 'qa', name: 'QA' }
const ops = { id: 'ops', name: 'Ops' }
const draft = (options: Partial<WritebackDraft['options']> = {}, guidance = ''): WritebackDraft =>
  ({ rules: { ...EMPTY_WRITEBACK, guidance }, lanes: [], options: { ...NO_WRITEBACK_OPTIONS, askOnIssue: true, ...options } })

describe('a writeback draft open while what is saved changes', () => {
  it('takes what is saved where nothing was edited', () => {
    const base = draft({ responders: [lead] })
    const saved = draft({ responders: [lead, qa] })
    expect(rebaseWritebackDraft(base, base, saved)).toEqual(saved)
  })

  it('keeps someone allowed from a comment meanwhile, and the user\'s edits', () => {
    const base = draft({ responders: [lead] })
    const mine = draft({ responders: [lead, ops], dryRun: true }, 'Be brief.')
    const saved = draft({ responders: [lead, qa] })
    expect(rebaseWritebackDraft(base, mine, saved)).toEqual(draft({ responders: [lead, ops, qa], dryRun: true }, 'Be brief.'))
  })

  it('leaves out whom the user removed here, and takes what they did not touch from what is saved', () => {
    const base = draft({ responders: [lead] })
    const mine = draft({ responders: [] })
    const saved = draft({ responders: [lead, qa], sharedCounts: true, askOnIssue: false })
    expect(rebaseWritebackDraft(base, mine, saved)).toEqual(draft({ responders: [qa], sharedCounts: true, askOnIssue: false }))
  })
})
