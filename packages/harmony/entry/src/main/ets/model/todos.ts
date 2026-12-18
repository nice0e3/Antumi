import { flagOf, numberOrNull, recordsOf, textOf, textOrNull } from '../link/json'
import type { JsonValue } from '../link/json'
import type { Todo } from './chat'
import { say } from './words'

// The agent's own steps for the turn (a todos item, and the stage state's copy of it), shown as 步骤:
// progress it replaces at will, gone after the turn, never a to-do. How far along, and the step
// under way in the words it uses then.
export function checklistDone(todos: Todo[]): number {
  return todos.filter((todo: Todo) => todo.status === 'completed').length
}

export function currentStep(todos: Todo[]): string | null {
  const step = todos.find((todo: Todo) => todo.status === 'in_progress')
  return step === undefined ? null : step.activeForm ?? step.content
}

// While steps remain: the dock shows how far along, and opens onto the list.
export function checklistOpen(todos: Todo[]): boolean {
  return todos.length > 0 && checklistDone(todos) < todos.length
}

// A conversation's to-dos as core keeps them (protocol todos.ts): what the agent wrote down for
// the user to do later, and what the user added, in titled groups. Read without zod, leniently: an
// item with no id or text is left out, as is a group with no id.
export interface TodoEntry {
  id: string
  text: string
  // user or agent: who it falls to.
  owner: string
  done: boolean
}

export interface TodoGroup {
  id: string
  title: string
  note: string | null
  items: TodoEntry[]
  updatedAt: number
}

export function parseTodoGroups(value: JsonValue | undefined): TodoGroup[] {
  const groups: TodoGroup[] = []
  for (const record of recordsOf(value)) {
    const id = textOrNull(record['id'])
    if (id === null) continue
    const items: TodoEntry[] = []
    for (const item of recordsOf(record['items'])) {
      const itemId = textOrNull(item['id'])
      const text = textOrNull(item['text'])
      if (itemId === null || text === null) continue
      items.push({ id: itemId, text: text, owner: textOf(item['owner'], 'user') === 'agent' ? 'agent' : 'user', done: flagOf(item['done']) })
    }
    groups.push({ id: id, title: textOf(record['title'], ''), note: textOrNull(record['note']), items: items, updatedAt: numberOrNull(record['updatedAt']) ?? 0 })
  }
  return groups
}

// A group is done once it has items and every one is ticked, as todoGroupDone says.
export function todoGroupDone(group: TodoGroup): boolean {
  return group.items.length > 0 && group.items.every((item: TodoEntry) => item.done)
}

export function openTodoCount(groups: TodoGroup[]): number {
  let count = 0
  for (const group of groups) count += group.items.filter((item: TodoEntry) => !item.done).length
  return count
}

// One side of the phone's to-do list: what is left ('open') or what is ticked ('done'). Each group
// keeps only its items on that side, in order, and a group with none there is left out; the group's
// own count and box still read the whole group.
export interface TodoView {
  group: TodoGroup
  items: TodoEntry[]
}

// owner: only that owner's items ('user' or 'agent'), '' for everyone's.
export function todoView(groups: TodoGroup[], side: string, owner: string = ''): TodoView[] {
  const done = side === 'done'
  const out: TodoView[] = []
  for (const group of groups) {
    const items = group.items.filter((item: TodoEntry) => item.done === done && (owner.length === 0 || item.owner === owner))
    if (items.length > 0) out.push({ group: group, items: items })
  }
  return out
}

export function doneTodoCount(groups: TodoGroup[]): number {
  let count = 0
  for (const group of groups) count += group.items.filter((item: TodoEntry) => item.done).length
  return count
}

export function openOwnedCount(groups: TodoGroup[], owner: string): number {
  let count = 0
  for (const group of groups) count += group.items.filter((item: TodoEntry) => !item.done && item.owner === owner).length
  return count
}

// The chip's value, as the Android app's: only what falls to the person is counted; an agent's items
// alone say so, so the chip never reads as if something waits on them.
export function todoChipValue(groups: TodoGroup[]): string {
  const mine = openOwnedCount(groups, 'user')
  if (mine > 0) return String(mine)
  const agents = openOwnedCount(groups, 'agent')
  return agents > 0 ? say('todos_agent_only', agents) : say('todos_all_finished')
}

// The open side, by whose move it is: the person's first, then what an agent can do, each only
// when it has something. A group with both kinds shows under each.
export interface TodoSection {
  owner: string
  count: number
  views: TodoView[]
}

export function openSections(groups: TodoGroup[]): TodoSection[] {
  const out: TodoSection[] = []
  for (const owner of ['user', 'agent']) {
    const views = todoView(groups, 'open', owner)
    let count = 0
    for (const view of views) count += view.items.length
    if (views.length > 0) out.push({ owner: owner, count: count, views: views })
  }
  return out
}

// Handing an item to the agent puts it in the composer for the person to send, as the desktop does:
// the item quoted, then the ask. The composer holds plain text, so the quote is Markdown, which the
// sent message draws as a quote (message-quotes.ts). A draft already there is kept, the hand-over
// after it.
export function handOverDraft(draft: string, item: string): string {
  const quote = item.trim().split('\n').map((line: string) => line.trim().length > 0 ? `> ${line}` : '>').join('\n')
  const block = `${quote}\n\n${say('todo_hand_over_ask')}`
  return draft.trim().length > 0 ? `${draft.replace(/\s+$/, '')}\n\n${block}` : block
}

// A tick the computer has not answered yet: one item, or the whole group when itemId is null.
export interface TodoCheck {
  groupId: string
  itemId: string | null
  done: boolean
}

function sameCheck(a: TodoCheck, b: TodoCheck): boolean {
  return a.groupId === b.groupId && a.itemId === b.itemId
}

// The list as the computer last said, with the ticks still on their way laid over it, so a tick
// shows at once; each gives way when the computer answers it.
export function withChecks(groups: TodoGroup[], checks: TodoCheck[]): TodoGroup[] {
  if (checks.length === 0) return groups.slice()
  return groups.map((group: TodoGroup): TodoGroup => {
    const mine = checks.filter((check: TodoCheck) => check.groupId === group.id)
    if (mine.length === 0) return group
    const items = group.items.map((item: TodoEntry): TodoEntry => {
      let done = item.done
      for (const check of mine) {
        if (check.itemId === null || check.itemId === item.id) done = check.done
      }
      return done === item.done ? item : { id: item.id, text: item.text, owner: item.owner, done: done }
    })
    return { id: group.id, title: group.title, note: group.note, items: items, updatedAt: group.updatedAt }
  })
}

// The newer of two ticks of the same thing replaces the older; a group's tick replaces its items'.
export function addCheck(checks: TodoCheck[], check: TodoCheck): TodoCheck[] {
  return checks.filter((each: TodoCheck) => !sameCheck(each, check) && !(check.itemId === null && each.groupId === check.groupId)).concat([check])
}
