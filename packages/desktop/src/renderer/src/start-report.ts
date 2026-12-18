import { create } from 'zustand'
import type { RpcConnection } from '@antumi/protocol'
import { DECLINED, perform, useCore } from './core-store'
import { appVersion } from './desktop-bridge'
import { getLocale } from './i18n'
import { supportReport } from './support-report'

// The error toast showing a failed start, and whose start it was, while core holds its report.
export const useStartReportOffer = create<{ conversationId: string; error: string } | null>()(() => null)

// Whether core holds a report of the conversation's latest start: only one that failed while
// launching its agent leaves one, so a refusal (capacity, a busy chat) offers none.
export async function hasStartReport(rpc: RpcConnection | null, conversationId: string): Promise<boolean> {
  if (!rpc?.features.includes('chat-start-report')) return false
  return Boolean(await rpc.call('conversations.startReport', { id: conversationId }).catch(() => null))
}

// Like perform(), for a call that starts a conversation's agent: when the start fails, the error
// toast offers the report of it. The conversation is asked for afterwards, as a task's may only
// exist once it has been tried.
export async function performStart<T>(conversationId: () => string | null | undefined, action: (rpc: RpcConnection) => Promise<T>): Promise<T | null> {
  let failed = false
  const result = await perform(async (rpc) => {
    failed = false
    try {
      return await action(rpc)
    } catch (error) {
      failed = error !== DECLINED
      throw error
    }
  })
  if (failed) void offerStartReport(conversationId())
  return result
}

async function offerStartReport(conversationId: string | null | undefined): Promise<void> {
  const { rpc, error } = useCore.getState()
  if (!conversationId || !error || !await hasStartReport(rpc, conversationId)) return
  if (useCore.getState().error === error) useStartReportOffer.setState({ conversationId, error }, true)
}

// The version and system the app runs on with the error the user saw, then core's report when it
// has one; it is redacted already.
export async function startReportText(conversationId: string, shown: string): Promise<string> {
  const { rpc } = useCore.getState()
  const report = rpc?.features.includes('chat-start-report')
    ? await rpc.call('conversations.startReport', { id: conversationId }).catch(() => null)
    : null
  const version = await appVersion()
  // Core's report has the error, its own version and the system; the desktop adds what only it knows.
  if (report) return `Desktop: ${version ?? 'unknown'} · Language: ${getLocale()}\n\n${report.text}`
  return supportReport(shown, version, window.antumi?.platform ?? navigator.platform, getLocale())
}

// An error of several lines, such as an agent's stderr ending in a traceback, as its summary and
// last line: that is where a failure says what went wrong.
export function briefError(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  if (lines.length <= 1) return text.trim()
  const first = lines[0] ?? ''
  const colon = first.indexOf('：')
  return `${colon === -1 ? '' : first.slice(0, colon + 1)}${lines.at(-1) ?? ''}`
}
