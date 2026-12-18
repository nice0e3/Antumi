import os from 'node:os'
import path from 'node:path'
import type { Transcript, TranscriptSource, TranscriptSummary } from '../../agent-transcripts'
import type { AttachmentStore } from '../../attachment-store'
import { codebuddyTranscripts } from '../codebuddy/codebuddy-transcripts'

// The WorkBuddy desktop app's own sessions. Its CLI is CodeBuddy's and keeps sessions the same way, in its config folder's projects/: the
// China build in ~/.workbuddy, WorkBuddy AI (the international build) in ~/.workbuddy-ai, as each build's product.json names its data folder
// (WORKBUDDY_CONFIG_DIR moves the China one). Read as WorkBuddy's, each named by its build, so a session continues on an account of that site.

export type WorkbuddyHomes = { china: string; international: string }

export const workbuddyHomes = (env: NodeJS.ProcessEnv = process.env, home = os.homedir()): WorkbuddyHomes => ({
  china: env.WORKBUDDY_CONFIG_DIR?.trim() || path.join(home, '.workbuddy'),
  international: path.join(home, '.workbuddy-ai')
})

// accountFor: the account a session of a site continues on (an account of that site keeps its sessions in that site's folder, where the
// CLI finds them); null for none, which leaves it to the account the conversation runs as.
export function workbuddyTranscripts(homes: () => WorkbuddyHomes = () => workbuddyHomes(), accountFor: (edition: keyof WorkbuddyHomes) => string | null = () => null): TranscriptSource {
  const sources = (): Array<{ edition: keyof WorkbuddyHomes; source: TranscriptSource; root: string }> => {
    const found = homes()
    return (['china', 'international'] as const).map((edition) => ({ edition, root: found[edition], source: codebuddyTranscripts(() => found[edition]) }))
  }
  const owner = (file: string) => sources().find(({ root }) => {
    const relative = path.relative(path.join(root, 'projects'), file)
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  })
  return {
    async scan(): Promise<TranscriptSummary[]> {
      const all: TranscriptSummary[] = []
      for (const { edition, source } of sources()) {
        for (const summary of await source.scan()) {
          const account = accountFor(edition)
          all.push({ ...summary, source: 'desktop', ...(account ? { account } : {}) })
        }
      }
      return all
    },
    async read(file: string, attachments?: AttachmentStore): Promise<Transcript> {
      const found = owner(file)
      if (!found) throw new Error('这不是 WorkBuddy 的会话记录')
      return found.source.read(file, attachments)
    },
    diagnostics: () => sources().flatMap(({ source }) => source.diagnostics?.() ?? [])
  }
}
