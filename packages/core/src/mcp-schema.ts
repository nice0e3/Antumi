import { z } from 'zod'
import { AGENT_CALL_TOOLS, AGENT_KINDS } from '@antumi/protocol'

// What an agent's MCP host is handed for each tool, measured in tokens it pays every turn and against
// budgets some hosts share across all servers (dropping the largest tools once over). Only the
// advertised JSON is trimmed: every call is still checked against the full Zod schema, whose
// errors say what was wrong.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Patterns that open on a slug's or a content hash's character class: identifiers the model
// copies from a list or a result rather than makes up, so their shape tells it nothing. Any other
// pattern (a time of day) is a rule the model must follow, and stays.
const IDENTIFIER_PATTERN = /^\^\[(?:a-z0-9|0-9a-f|a-f0-9)\]/

const AGENT_HINT = `智能体 id，如 claude、codex；可用的见 ${AGENT_CALL_TOOLS.list}`

// The agent enum, repeated wherever a tool names an agent, goes as a plain string; a wrong id is
// refused with the valid ones listed.
function isAgentEnum(values: unknown): values is unknown[] {
  return Array.isArray(values) && AGENT_KINDS.every((kind) => values.includes(kind))
}

// Bounds that only guard core (lengths, list sizes) go; bounds the model must know (a minute's
// 0–59, a team's 2–8 members, a short name's length) stay.
function dropped(key: string, value: unknown, node: Record<string, unknown>): boolean {
  switch (key) {
    case '$schema':
      return true
    case 'additionalProperties':
      return typeof value === 'boolean'
    case 'format':
      return value === 'uuid'
    case 'pattern':
      return node.format === 'uuid' || (typeof value === 'string' && IDENTIFIER_PATTERN.test(value))
    case 'minimum':
      return value === Number.MIN_SAFE_INTEGER
    case 'maximum':
      return value === Number.MAX_SAFE_INTEGER
    case 'minLength':
    case 'minItems':
      return value === 1
    case 'maxLength':
      return typeof value === 'number' && value >= 200
    case 'maxItems':
      return typeof value === 'number' && value >= 50
    case 'default':
      return value === null || value === '' || (Array.isArray(value) && value.length === 0)
    case 'required':
      return Array.isArray(value) && value.length === 0
    default:
      return false
  }
}

const isNull = (schema: unknown) => isRecord(schema) && schema.type === 'null' && Object.keys(schema).length === 1

function compactNode(node: Record<string, unknown>): Record<string, unknown> {
  // Null as the default is the same as leaving it out, so the null branch says nothing. Where null
  // means something else (clearing a field in an edit) it has no such default, and stays.
  if (node.default === null && Array.isArray(node.anyOf) && node.anyOf.some(isNull)) {
    const { anyOf, default: _default, ...rest } = node
    const others = anyOf.filter((branch) => !isNull(branch))
    const [only] = others
    return compactNode(others.length === 1 && isRecord(only) ? { ...only, ...rest } : { ...rest, anyOf: others })
  }
  if (node.default === null && Array.isArray(node.type) && node.type.includes('null')) {
    const { default: _default, type, ...rest } = node
    const others = type.filter((each) => each !== 'null')
    return compactNode({ ...rest, type: others.length === 1 ? others[0] : others })
  }
  if (isAgentEnum(node.enum)) {
    const { enum: values, type: _type, description, ...rest } = node
    const hint = values.length > AGENT_KINDS.length ? `${AGENT_HINT}，或 ${values.filter((value) => !AGENT_KINDS.some((kind) => kind === value)).join('、')}` : AGENT_HINT
    return compactNode({ type: 'string', ...rest, description: typeof description === 'string' ? `${description}（${hint}）` : hint })
  }
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (dropped(key, value, node)) continue
    if ((key === 'properties' || key === '$defs' || key === 'definitions') && isRecord(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, compactSchema(schema)]))
    } else if (key === 'items' || key === 'additionalProperties' || key === 'not' || key === 'propertyNames') {
      out[key] = compactSchema(value)
    } else if ((key === 'anyOf' || key === 'oneOf' || key === 'allOf' || key === 'prefixItems') && Array.isArray(value)) {
      out[key] = value.map(compactSchema)
    } else {
      out[key] = value
    }
  }
  return out
}

// A JSON Schema as a tool advertises it, compacted (see dropped and compactNode). Safe to apply twice.
export function compactSchema(schema: unknown): unknown {
  return isRecord(schema) ? compactNode(schema) : schema
}

// A Zod schema as a tool's inputSchema: what a caller may send, so fields with a default are optional.
export function mcpInputSchema(schema: z.ZodType): Record<string, unknown> {
  return compactNode(z.toJSONSchema(schema, { io: 'input' }))
}
