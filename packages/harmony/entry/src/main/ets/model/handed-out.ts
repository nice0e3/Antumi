import { numberOf, recordOrNull, recordsOf, textOf, textOrNull, textsOf } from '../link/json'
import type { JsonValue } from '../link/json'
import { parseAgentProfile } from './agents'
import type { AgentProfile } from './agents'
import { conversationAsking, conversationWaiting } from './conversation'
import type { Conversation } from './conversation'
import type { ChatItem } from './chat'
import { agentQuestionCallIds, deliveredQuestions } from './delegation-delivery'
import type { DeliveredQuestion } from './delegation-delivery'
import { checkMove } from './task'
import type { Task } from './task'
import { say } from './words'

// What a conversation handed out, as the phone shows it on the 委派 page and answers for it in the
// caller's own chat (the Android app's handed-out.ts): its delegated members (protocol's AgentCall)
// and the board tasks it handed out (TaskCall), the members and tasks waiting on the user, the
// questions they asked it, the tasks back for review. The rules are protocol's, read leniently.

export interface CallerQuestion {
  id: string
  text: string
  options: string[]
  askedAt: number
  // The go of the work it was asked in.
  attempt: number
  answer: string | null
}

export interface AgentCall {
  id: string
  parentId: string
  conversationId: string
  profile: AgentProfile
  instruction: string
  // queued, starting, running, awaiting, completed, failed or cancelled
  state: string
  result: string | null
  error: string | null
  // What a queued call waits for: parent, writer or capacity; null for nothing said.
  waiting: string | null
  attempt: number
  questions: CallerQuestion[]
  createdAt: number
  updatedAt: number
}

export interface TaskCall {
  id: string
  parentId: string
  taskId: string
  title: string
  name: string
  agent: string
  conversationId: string | null
  // queued, starting, running, awaiting, review, done, failed or cancelled
  state: string
  attempt: number
  result: string | null
  questions: CallerQuestion[]
  updatedAt: number
}

function questionsOf(value: JsonValue | undefined): CallerQuestion[] {
  const out: CallerQuestion[] = []
  for (const record of recordsOf(value)) {
    const id = textOrNull(record['id'])
    if (id === null) continue
    out.push({
      id: id, text: textOf(record['text'], ''), options: textsOf(record['options']), askedAt: numberOf(record['askedAt'], 0),
      attempt: numberOf(record['attempt'], 0), answer: textOrNull(record['answer'])
    })
  }
  return out
}

// null for what is not a delegation the phone can show.
export function parseAgentCall(value: JsonValue | undefined): AgentCall | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  const parentId = textOrNull(record['parentId'])
  const conversationId = textOrNull(record['conversationId'])
  const profile = parseAgentProfile(record['profile'])
  const state = textOrNull(record['state'])
  if (id === null || parentId === null || conversationId === null || profile === null || state === null) return null
  return {
    id: id, parentId: parentId, conversationId: conversationId, profile: profile, instruction: textOf(record['instruction'], ''), state: state,
    result: textOrNull(record['result']), error: textOrNull(record['error']), waiting: textOrNull(record['waiting']), attempt: numberOf(record['attempt'], 0),
    questions: questionsOf(record['questions']), createdAt: numberOf(record['createdAt'], 0), updatedAt: numberOf(record['updatedAt'], 0)
  }
}

export function parseTaskCall(value: JsonValue | undefined): TaskCall | null {
  const record = recordOrNull(value)
  if (record === null) return null
  const id = textOrNull(record['id'])
  const parentId = textOrNull(record['parentId'])
  const taskId = textOrNull(record['taskId'])
  const state = textOrNull(record['state'])
  if (id === null || parentId === null || taskId === null || state === null) return null
  return {
    id: id, parentId: parentId, taskId: taskId, title: textOf(record['title'], ''), name: textOf(record['name'], ''), agent: textOf(record['agent'], ''),
    conversationId: textOrNull(record['conversationId']), state: state, attempt: numberOf(record['attempt'], 0), result: textOrNull(record['result']),
    questions: questionsOf(record['questions']), updatedAt: numberOf(record['updatedAt'], 0)
  }
}

// Each read alone: one a newer core describes differently drops by itself.
export function parseAgentCalls(value: JsonValue | undefined): AgentCall[] {
  const out: AgentCall[] = []
  if (!Array.isArray(value)) return out
  for (const raw of value) {
    const call = parseAgentCall(raw)
    if (call !== null) out.push(call)
  }
  return out
}

export function parseTaskCalls(value: JsonValue | undefined): TaskCall[] {
  const out: TaskCall[] = []
  if (!Array.isArray(value)) return out
  for (const raw of value) {
    const call = parseTaskCall(raw)
    if (call !== null) out.push(call)
  }
  return out
}

const OPEN_STATES = ['queued', 'starting', 'running', 'awaiting']

// The question the work waits on: the latest of its current go, unanswered, while it is open.
export function openQuestion(state: string, attempt: number, questions: CallerQuestion[]): CallerQuestion | null {
  if (OPEN_STATES.indexOf(state) < 0) return null
  for (let index = questions.length - 1; index >= 0; index--) {
    const question = questions[index]
    if (question.attempt === attempt) return question.answer === null ? question : null
  }
  return null
}

// Handed-out tasks whose agent waits on the user (an approval, a question of its agent's own),
// answered beside the caller's composer as a member's are. One waiting on the caller's answer is not.
export function taskCallsWaitingOnUser(calls: TaskCall[]): TaskCall[] {
  return calls.filter((call: TaskCall) => call.state === 'awaiting' && openQuestion(call.state, call.attempt, call.questions) === null && call.conversationId !== null)
}

// A handed-out task back for the user to accept or send back. acceptable: its task may be moved to done now.
export interface TaskReview {
  call: TaskCall
  acceptable: boolean
}

// Those whose task is under review, oldest first, by the task's own rules.
export function taskCallsToReview(calls: TaskCall[], tasks: Map<string, Task>): TaskReview[] {
  const out: TaskReview[] = []
  for (const call of calls) {
    const task = tasks.get(call.taskId)
    if (call.state === 'review' && task !== undefined && task.status === 'review') out.push({ call: call, acceptable: checkMove(task, 'done') === null })
  }
  return out.sort((a: TaskReview, b: TaskReview) => a.call.updatedAt - b.call.updatedAt)
}

// What a review card says of the result: its first line that says anything.
export function resultSummary(result: string | null): string {
  if (result === null) return ''
  return result.split('\n').find((line: string) => line.trim().length > 0) ?? ''
}

// One handed-out piece of work whose own conversation waits on the user, answered in the caller's
// chat with that conversation's request.
export interface Waiter {
  conversation: Conversation
  name: string
  agent: string
}

function waits(conversation: Conversation | undefined): boolean {
  return conversation !== undefined && !conversation.archived && (conversationWaiting(conversation) || conversationAsking(conversation))
}

export function waitersOf(id: string, conversations: Map<string, Conversation>, calls: AgentCall[], tasks: TaskCall[]): Waiter[] {
  const out: Waiter[] = []
  conversations.forEach((conversation: Conversation) => {
    if (conversation.parentId !== id || !waits(conversation)) return
    const call = calls.find((each: AgentCall) => each.conversationId === conversation.id)
    out.push({ conversation: conversation, name: call !== undefined ? call.profile.name : conversation.title, agent: conversation.agent })
  })
  const members = out.length
  for (const call of taskCallsWaitingOnUser(tasks)) {
    const conversation = conversations.get(call.conversationId ?? '')
    if (conversation === undefined || !waits(conversation)) continue
    if (out.slice(0, members).some((member: Waiter) => member.conversation.id === conversation.id)) continue
    out.push({ conversation: conversation, name: call.name, agent: call.agent })
  }
  return out.sort((a: Waiter, b: Waiter) => a.conversation.updatedAt - b.conversation.updatedAt)
}

// The line a waiter shows in the caller's chat.
export function waiterText(waiter: Waiter): string {
  const request = waiter.conversation.request
  return request !== null && request.kind === 'question' ? say('waiter_question', waiter.name) : say('waiter_approval', waiter.name)
}

// A question a member or task asked its caller. open: the one still waiting on an answer, which the
// user may give in the caller's place (its id), '' for none.
export interface AskedQuestion {
  callId: string
  parentId: string
  name: string
  agent: string
  text: string
  options: string[]
  openId: string
}

// Who asked what in an agent-question message, as the message says it, open while it is the
// question still waiting: a later question has a message of its own.
export function askedIn(item: ChatItem, calls: AgentCall[], tasks: TaskCall[]): AskedQuestion[] {
  const given: DeliveredQuestion[] = item.kind === 'user' ? deliveredQuestions(item.text) : []
  const out: AskedQuestion[] = []
  for (const callId of agentQuestionCallIds(item)) {
    const delivered = given.find((each: DeliveredQuestion) => each.callId === callId)
    const member = calls.find((each: AgentCall) => each.id === callId)
    const task = tasks.find((each: TaskCall) => each.id === callId)
    const name = delivered !== undefined ? delivered.name : member !== undefined ? member.profile.name : task !== undefined ? task.name : null
    if (name === null) continue
    const waiting = member !== undefined ? openQuestion(member.state, member.attempt, member.questions)
      : task !== undefined ? openQuestion(task.state, task.attempt, task.questions) : null
    const open = waiting !== null && (delivered === undefined || delivered.questionId === waiting.id)
    out.push({
      callId: callId, parentId: member !== undefined ? member.parentId : task !== undefined ? task.parentId : '', name: name,
      agent: member !== undefined ? member.profile.agent : task !== undefined ? task.agent : '',
      text: delivered !== undefined ? delivered.question : waiting !== null ? waiting.text : '',
      options: delivered !== undefined ? delivered.options : waiting !== null ? waiting.options : [],
      openId: open && waiting !== null ? waiting.id : ''
    })
  }
  return out
}

interface Dated {
  at: number
  asked: AskedQuestion
}

// The questions members and tasks wait on the user to answer in their caller's place, oldest first:
// what the chat docks above its composer, where a list that jumps cannot make a tap miss.
export function openCallerQuestions(calls: AgentCall[], tasks: TaskCall[]): AskedQuestion[] {
  const open: Dated[] = []
  for (const call of calls) {
    const waiting = openQuestion(call.state, call.attempt, call.questions)
    if (waiting !== null) {
      open.push({ at: waiting.askedAt, asked: {
        callId: call.id, parentId: call.parentId, name: call.profile.name, agent: call.profile.agent, text: waiting.text, options: waiting.options, openId: waiting.id
      } })
    }
  }
  for (const call of tasks) {
    const waiting = openQuestion(call.state, call.attempt, call.questions)
    if (waiting !== null) {
      open.push({ at: waiting.askedAt, asked: {
        callId: call.id, parentId: call.parentId, name: call.name, agent: call.agent, text: waiting.text, options: waiting.options, openId: waiting.id
      } })
    }
  }
  return open.sort((a: Dated, b: Dated) => a.at - b.at).map((each: Dated) => each.asked)
}

// Whether the caller's chat offers the 委派 page: where the computer shows phones its delegations,
// on a conversation of the user's own that has handed work out (members followed, or open ones
// counted), not a member, a group chat's, a team's, a helper or a routine's run.
export function delegationsOffered(conversation: Conversation, supported: boolean, calls: AgentCall[]): boolean {
  return supported && conversation.parentId === null && conversation.discussionId === null && conversation.squadRunId === null && !conversation.helper &&
    conversation.routineId === null && (calls.length > 0 || conversation.delegationOpen > 0)
}

// Latest first, as the 委派 page lists them.
export function delegationOrder(calls: AgentCall[]): AgentCall[] {
  return calls.slice().sort((a: AgentCall, b: AgentCall) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// What a member's row says under its name: why it failed, what it brought back, or what it was asked.
export function delegationSummary(call: AgentCall): string {
  return call.error ?? call.result ?? call.instruction
}

// Not started yet: its details, not its conversation, are what there is to open.
export function delegationStarting(call: AgentCall): boolean {
  return call.state === 'queued' || call.state === 'starting'
}

// What a call not started waits for.
export function delegationWaitText(call: AgentCall): string {
  if (call.state === 'queued' && call.waiting === 'parent') return say('delegation_wait_parent')
  if (call.state === 'queued' && call.waiting === 'writer') return say('delegation_wait_writer')
  if (call.state === 'queued' && call.waiting === 'capacity') return say('delegation_wait_capacity')
  return say('delegation_not_started')
}

interface Identified {
  id: string
}

// A list read once and then kept by its change notifications, which are subscribed before it is
// asked for: a change told while the list was on its way is newer than the list and wins (the
// Android app's LiveListUpdates). Made as the read starts; until the list arrives, changes are held,
// not shown, since the list would hold only those that changed.
export class LiveList<T extends Identified> {
  private items: Map<string, T> = new Map<string, T>()
  private told: Map<string, T> = new Map<string, T>()
  private read: boolean = false

  // A change told; the list as it now stands, or null while it is not read yet.
  changed(value: T): T[] | null {
    this.told.set(value.id, value)
    if (!this.read) return null
    this.items.set(value.id, value)
    return this.values()
  }

  // The list read, with every change told since the read began laid over it.
  arrived(list: T[]): T[] {
    const merged = new Map<string, T>()
    for (const each of list) merged.set(each.id, each)
    this.told.forEach((value: T, id: string) => merged.set(id, value))
    this.items = merged
    this.read = true
    return this.values()
  }

  values(): T[] {
    const out: T[] = []
    this.items.forEach((value: T) => out.push(value))
    return out
  }
}
