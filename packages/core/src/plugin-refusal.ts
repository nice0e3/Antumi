import type { PluginRefusal } from '@antumi/protocol'
import { PluginHostError } from './plugin-host'
import { Rejection } from './rejection'

export function refusal(reason: string, message: string = reason): PluginRefusal {
  return { ok: false, reason: reason.slice(0, 100), message: message.slice(0, 500) }
}

// A write refused where the user's own click would be (a Rejection) answers with that refusal for
// the plugin to read; anything else stays a failure.
export async function refusing<T>(act: () => Promise<T>): Promise<T | PluginRefusal> {
  try {
    return await act()
  } catch (error) {
    if (error instanceof Rejection) return refusal(error.reason, error.message)
    throw error
  }
}

export function notFound(what: string): PluginHostError {
  return new PluginHostError('not-found', `没有${what}`)
}

// A read of something gone, or never there, is not-found rather than a failure.
export async function reading<T>(what: string, act: () => T | Promise<T>): Promise<T> {
  try {
    return await act()
  } catch (error) {
    if (error instanceof Rejection && error.reason.endsWith('not-found')) throw notFound(what)
    throw error
  }
}

export function clip(text: string, limit: number): { text: string; truncated: boolean } {
  return text.length > limit ? { text: text.slice(0, limit), truncated: true } : { text, truncated: false }
}
