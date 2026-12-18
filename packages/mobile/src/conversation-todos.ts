import { openTodoCount, todoGroupDone, type TodoGroup, type TodoItem, type TodoOwner } from '@antumi/protocol'
import { t } from './i18n'

// A conversation's to-dos as the phone shows them (protocol todos.ts): what is left after a turn,
// in titled groups, each item the person's to do or one an agent may do when asked. Not the agent's
// steps for the turn (agent-checklist.ts).

export { openTodoCount, todoGroupDone }

// A computer that lets this phone read them; one without the feature shows none.
export function todosShown(features: readonly string[]): boolean {
  return features.includes('mobile-todos')
}

// Ticking is the operating phone's alone; a phone that only views reads the list.
export function todosTickable(features: readonly string[], operate: boolean): boolean {
  return todosShown(features) && operate
}

export function doneTodoCount(groups: readonly Pick<TodoGroup, 'items'>[]): number {
  return groups.reduce((sum, group) => sum + group.items.filter((item) => item.done).length, 0)
}

export function openOwnedCount(groups: readonly Pick<TodoGroup, 'items'>[], owner: TodoOwner): number {
  return groups.reduce((sum, group) => sum + group.items.filter((item) => !item.done && item.owner === owner).length, 0)
}

// The chip's value: only what falls to the person is counted; an agent's items alone say so, so
// the chip never reads as if something waits on them.
export function todoChipValue(groups: readonly Pick<TodoGroup, 'items'>[]): string {
  const mine = openOwnedCount(groups, 'user')
  if (mine > 0) return String(mine)
  const agents = openOwnedCount(groups, 'agent')
  return agents > 0 ? t('todosAgentOnly', { count: agents }) : t('todosAllFinished')
}

// One side of the list: each group with only its items on that side (and of that owner, when given),
// in order, a group with none there left out. The group's own count and box still read the whole group.
export type TodoSide = 'open' | 'done'
export type TodoView = { group: TodoGroup; items: TodoItem[] }

export function todoSide(groups: readonly TodoGroup[], side: TodoSide, owner: TodoOwner | null = null): TodoView[] {
  const done = side === 'done'
  return groups.flatMap((group) => {
    const items = group.items.filter((item) => item.done === done && (owner === null || item.owner === owner))
    return items.length > 0 ? [{ group, items }] : []
  })
}

// The open side, by whose move it is: the person's first, then what an agent can do, each only
// when it has something. A group with both kinds shows under each.
export type TodoSection = { owner: TodoOwner; count: number; views: TodoView[] }

export function openSections(groups: readonly TodoGroup[]): TodoSection[] {
  const owners: readonly TodoOwner[] = ['user', 'agent']
  return owners.flatMap((owner) => {
    const views = todoSide(groups, 'open', owner)
    return views.length > 0 ? [{ owner, count: views.reduce((sum, view) => sum + view.items.length, 0), views }] : []
  })
}

// Handing an item to the agent puts it in the composer for the person to send, as the desktop does:
// the item quoted, then the ask. The phone's composer holds plain text, not the desktop's quote
// cards, so the quote is Markdown, which the sent message draws as a quote (message-quotes.ts). A
// draft already there is kept, the hand-over after it.
export function handOverDraft(draft: string, item: string): string {
  const quote = item.trim().split('\n').map((line) => (line.trim() ? `> ${line}` : '>')).join('\n')
  const block = `${quote}\n\n${t('todoHandOverAsk')}`
  return draft.trim() ? `${draft.trimEnd()}\n\n${block}` : block
}

// A tick the computer has not answered yet: one item, or the whole group when itemId is null.
export type TodoCheck = { groupId: string; itemId: string | null; done: boolean }

export function sameCheck(a: TodoCheck, b: Pick<TodoCheck, 'groupId' | 'itemId'>): boolean {
  return a.groupId === b.groupId && a.itemId === b.itemId
}

// The list as the computer last said, with the ticks still on their way laid over it, so a tick
// shows at once; each gives way when the computer answers it.
export function withChecks(groups: readonly TodoGroup[], checks: readonly TodoCheck[]): TodoGroup[] {
  if (checks.length === 0) return [...groups]
  return groups.map((group) => {
    const mine = checks.filter((check) => check.groupId === group.id)
    if (mine.length === 0) return group
    const items = group.items.map((item) => mine.reduce((current, check) =>
      check.itemId === null || check.itemId === item.id ? (current.done === check.done ? current : { ...current, done: check.done }) : current, item))
    return { ...group, items }
  })
}

// The newer of two ticks of the same thing replaces the older; a group's tick replaces its items'.
export function addCheck(checks: readonly TodoCheck[], check: TodoCheck): TodoCheck[] {
  return [...checks.filter((each) => !sameCheck(each, check) && !(check.itemId === null && each.groupId === check.groupId)), check]
}
