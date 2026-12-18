import { numberOf, parseJson, recordOrNull, recordsOf, textOrNull, textsOf } from '../link/json'
import type { JsonRecord, JsonValue } from '../link/json'
import type { ChatItem } from './chat'
import { say } from './words'

// The messages core hands a caller for its delegations (protocol's delegation-delivery.ts): the
// results that came back, and the questions its members and tasks asked it. Each carries its calls
// in its id and what was handed over as one line of JSON, read back here to draw it.

const RESULT_IDS = /^u:agent-result:([0-9a-f-]{36}(?:#\d+)?(?:,[0-9a-f-]{36}(?:#\d+)?)*)$/
const QUESTION_IDS = /^u:agent-question:([0-9a-f-]{36}#\d+(?:,[0-9a-f-]{36}#\d+)*)$/

function callIds(item: ChatItem, pattern: RegExp): string[] {
  const found = item.kind === 'user' ? pattern.exec(item.id) : null
  if (found === null) return []
  return found[1].split(',').map((id: string) => id.replace(/#\d+$/, ''))
}

// The calls whose results core sent back in this message: one, or those back together.
export function agentResultCallIds(item: ChatItem): string[] {
  return callIds(item, RESULT_IDS)
}

// The calls whose questions core handed the caller in this message.
export function agentQuestionCallIds(item: ChatItem): string[] {
  return callIds(item, QUESTION_IDS)
}

export interface DeliveredResult {
  callId: string
  name: string
  state: string
  result: string | null
  error: string | null
}

export interface DeliveredQuestion {
  callId: string
  name: string
  questionId: string
  number: number
  question: string
  options: string[]
}

// The first line that is a JSON object or list of them, each read by `read`; [] where none reads
// whole, as zod's union refuses a list with one bad entry.
function deliveredLine<T>(text: string, read: (record: JsonRecord) => T | null): T[] {
  for (const line of text.split('\n')) {
    if (!line.startsWith('{') && !line.startsWith('[')) continue
    const parsed: JsonValue | undefined = parseJson(line)
    if (parsed === undefined) continue
    const single = recordOrNull(parsed)
    const records: JsonRecord[] = Array.isArray(parsed) ? recordsOf(parsed) : single !== null ? [single] : []
    if (Array.isArray(parsed) && records.length !== parsed.length) continue
    const out: T[] = []
    for (const record of records) {
      const each = read(record)
      if (each !== null) out.push(each)
    }
    if (out.length === records.length && (records.length > 0 || Array.isArray(parsed))) return out
  }
  return []
}

function resultOf(record: JsonRecord): DeliveredResult | null {
  const callId = textOrNull(record['callId'])
  const name = textOrNull(record['name'])
  const state = textOrNull(record['state'])
  if (callId === null || name === null || state === null) return null
  return { callId: callId, name: name, state: state, result: textOrNull(record['result']), error: textOrNull(record['error']) }
}

function questionOf(record: JsonRecord): DeliveredQuestion | null {
  const callId = textOrNull(record['callId'])
  const name = textOrNull(record['name'])
  const questionId = textOrNull(record['questionId'])
  const question = textOrNull(record['question'])
  const number = numberOf(record['number'], 0)
  if (record['kind'] !== 'agent-question' || callId === null || name === null || questionId === null || question === null || number < 1) return null
  return { callId: callId, name: name, questionId: questionId, number: number, question: question, options: textsOf(record['options']) }
}

// What the main agent was given back, read from the message.
export function deliveredResults(text: string): DeliveredResult[] {
  return deliveredLine<DeliveredResult>(text, resultOf)
}

// The questions the caller was handed, read from the message.
export function deliveredQuestions(text: string): DeliveredQuestion[] {
  return deliveredLine<DeliveredQuestion>(text, questionOf)
}

// How a result's call ended, as the row under 「收到委派结果」 names it.
export function deliveredStateName(state: string): string {
  switch (state) {
    case 'completed': return say('delivered_completed')
    case 'failed': return say('delivered_failed')
    case 'cancelled': return say('delivered_cancelled')
    case 'review': return say('delivered_review')
    default: return state
  }
}
