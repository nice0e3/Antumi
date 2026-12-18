// Parsed JSON as it comes off the link, and readers that take a field as the type the screens
// need or a default: zod does not run under ArkTS, and a newer core may send what this app
// cannot read.

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonRecord
export interface JsonRecord {
  [key: string]: JsonValue
}

export function parseJson(raw: string): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(raw)
    return parsed
  } catch {
    return undefined
  }
}

export function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function recordOrNull(value: JsonValue | undefined): JsonRecord | null {
  return isRecord(value) ? value : null
}

export function textOf(value: JsonValue | undefined, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

export function textOrNull(value: JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null
}

export function numberOf(value: JsonValue | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function numberOrNull(value: JsonValue | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function flagOf(value: JsonValue | undefined): boolean {
  return value === true
}

// The strings in an array, anything else in it skipped; [] for what is not an array.
export function textsOf(value: JsonValue | undefined): string[] {
  const out: string[] = []
  if (!Array.isArray(value)) return out
  for (const each of value) {
    if (typeof each === 'string') out.push(each)
  }
  return out
}

export function recordsOf(value: JsonValue | undefined): JsonRecord[] {
  const out: JsonRecord[] = []
  if (!Array.isArray(value)) return out
  for (const each of value) {
    if (isRecord(each)) out.push(each)
  }
  return out
}
