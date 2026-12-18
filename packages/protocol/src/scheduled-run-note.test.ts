import { describe, expect, it } from 'vitest'
import { scheduledRunIn, withoutMessageNotes } from './agent-update'
import { workNoteMessage } from './handed-out-work'
import { LOOK_ONLY_NOTE, UNATTENDED_NOTE, UNATTENDED_WAITS_NOTE, parseScheduledRun, scheduledRunMessage } from './scheduled-run-note'

describe('scheduled run messages', () => {
  it('names the routine before the note and gives both back, with what the run asked', () => {
    const message = scheduledRunMessage(UNATTENDED_NOTE, '写今天的日报', '日报')
    expect(message.startsWith('（定时任务「日报」）')).toBe(true)
    expect(parseScheduledRun(message)).toEqual({ routine: '日报', note: UNATTENDED_NOTE, text: '写今天的日报' })
  })

  it('reads a run from before routines were named, a held one, and one told to only look', () => {
    expect(parseScheduledRun(`${UNATTENDED_NOTE}\n\n看一圈`)).toEqual({ routine: null, note: UNATTENDED_NOTE, text: '看一圈' })
    expect(parseScheduledRun(scheduledRunMessage(UNATTENDED_WAITS_NOTE + LOOK_ONLY_NOTE, '看一圈', '晨报')))
      .toEqual({ routine: '晨报', note: UNATTENDED_WAITS_NOTE + LOOK_ONLY_NOTE, text: '看一圈' })
    expect(parseScheduledRun(UNATTENDED_NOTE)).toEqual({ routine: null, note: UNATTENDED_NOTE, text: '' })
  })

  it('keeps a title with brackets of its own whole', () => {
    expect(parseScheduledRun(scheduledRunMessage(UNATTENDED_NOTE, 'go', '「周报」）草稿'))?.routine).toBe('「周报」）草稿')
  })

  it('leaves alone a message that only starts like one', () => {
    expect(parseScheduledRun(`${UNATTENDED_NOTE}然后呢`)).toBeNull()
    expect(parseScheduledRun('（定时任务「日报」）写今天的日报')).toBeNull()
    expect(parseScheduledRun('写今天的日报')).toBeNull()
  })

  it('is found past the notes core puts before a message, and comes off with them', () => {
    const message = workNoteMessage('- 任务 abc 待验收', scheduledRunMessage(UNATTENDED_NOTE, '看一圈', '晨报'))
    expect(scheduledRunIn(message)?.routine).toBe('晨报')
    expect(withoutMessageNotes(message)).toBe('看一圈')
  })
})
