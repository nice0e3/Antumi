import type { SourceWritebackConfig, WritebackLane, WritebackOptions, WritebackPerson } from '@antumi/protocol'

export type WritebackDraft = { rules: SourceWritebackConfig; lanes: WritebackLane[]; options: WritebackOptions }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
// The user's where they changed it here, else what is saved now.
const pick = <T>(base: T, mine: T, theirs: T): T => same(mine, base) ? theirs : mine

// People added meanwhile (allowed from a comment's row) stay, unless the user removed them here.
function people(base: readonly WritebackPerson[], mine: readonly WritebackPerson[], theirs: readonly WritebackPerson[]): WritebackPerson[] {
  const removed = new Set(base.filter((person) => !mine.some((each) => each.id === person.id)).map((person) => person.id))
  return [...mine, ...theirs.filter((person) => !removed.has(person.id) && !mine.some((each) => each.id === person.id))]
}

// The settings open on a draft while what is saved changes under it: saving the draft must not undo
// that change, nor the change lose what the user has not saved yet.
export function rebaseWritebackDraft(base: WritebackDraft, draft: WritebackDraft, saved: WritebackDraft): WritebackDraft {
  if (same(draft, base)) return saved
  const responders = people(base.options.responders ?? [], draft.options.responders ?? [], saved.options.responders ?? [])
  const askOnIssue = pick(base.options.askOnIssue, draft.options.askOnIssue, saved.options.askOnIssue)
  return {
    rules: pick(base.rules, draft.rules, saved.rules),
    lanes: pick(base.lanes, draft.lanes, saved.lanes),
    options: {
      dryRun: pick(base.options.dryRun, draft.options.dryRun, saved.options.dryRun),
      sharedCounts: pick(base.options.sharedCounts, draft.options.sharedCounts, saved.options.sharedCounts),
      ...(askOnIssue === undefined ? {} : { askOnIssue }),
      ...(responders.length || saved.options.responders || draft.options.responders ? { responders } : {})
    }
  }
}
