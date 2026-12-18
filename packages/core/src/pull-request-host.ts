import type { PullRequestCheck, PullRequestComment, PullRequestFailure, PullRequestMergeMethod, PullRequestProblem, PullRequestRepo, PullRequestReview } from '@antumi/protocol'

// What PullRequestService needs of a host (GitHub, GitLab, CNB): each client keeps its own credentials,
// talks only to its own API, and answers in these terms.

// What a host refused or failed, in terms every client can explain.
export class HostError extends Error {
  constructor(
    readonly code: PullRequestFailure,
    message: string
  ) {
    super(message)
    this.name = 'HostError'
  }
}

export function pullRequestProblem(error: unknown): PullRequestProblem {
  if (error instanceof HostError) return { code: error.code, message: error.message }
  return { code: 'request-failed', message: error instanceof Error ? error.message : String(error) }
}

// A pull request as the host has it, reduced to what core keeps. headOwner is null when the fork
// it came from is gone. pipeline: GitLab's head pipeline, whose jobs are its checks, null when it
// has none; GitHub reads checks off the head commit and leaves it out.
export type HostPull = {
  number: number
  url: string
  state: 'open' | 'merged' | 'closed'
  draft: boolean
  title: string
  headSha: string
  headRef: string
  headOwner: string | null
  base: string
  mergeable: 'mergeable' | 'conflicting' | 'unknown'
  mergedAt: number | null
  updatedAt: number
  pipeline?: number | null
}

export type CreatePullFields = { title: string; body: string; head: string; base: string; draft: boolean }

export interface PullRequestHost {
  // Whether any credential for the repo's host is at hand, without asking it; the `auth` blocker.
  available(repo?: PullRequestRepo): Promise<boolean>
  // The account a repo goes by, once chosen; null before.
  accountFor(repo: PullRequestRepo): string | null
  defaultBranch(repo: PullRequestRepo): Promise<string>
  pull(repo: PullRequestRepo, number: number): Promise<HostPull>
  // Every pull request whose head is the branch in this repo (not a fork's), open or not, newest first.
  pullsByHead(repo: PullRequestRepo, branch: string): Promise<HostPull[]>
  createPull(repo: PullRequestRepo, fields: CreatePullFields): Promise<HostPull>
  checks(repo: PullRequestRepo, pull: Pick<HostPull, 'headSha' | 'pipeline'>): Promise<PullRequestCheck[]>
  reviews(repo: PullRequestRepo, number: number): Promise<PullRequestReview[]>
  comments(repo: PullRequestRepo, number: number): Promise<PullRequestComment[]>
  // The end of a failed job's log, or null when there is none to read.
  jobLogTail(repo: PullRequestRepo, jobId: string): Promise<string | null>
  // Merges only while the head is still `sha`; the host refuses when it moved.
  merge(repo: PullRequestRepo, number: number, method: PullRequestMergeMethod, sha: string): Promise<void>
}

// The last `max` bytes of a stream, so a huge log is never held whole.
export async function readTail(body: ReadableStream<Uint8Array>, max: number): Promise<string> {
  const reader = body.getReader()
  let chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    size += value.byteLength
    while (size - (chunks[0]?.byteLength ?? 0) >= max && chunks.length > 1) size -= chunks.shift()?.byteLength ?? 0
  }
  const bytes = Buffer.concat(chunks)
  chunks = []
  return bytes.subarray(Math.max(0, bytes.byteLength - max)).toString('utf8')
}

export const isoTime = (iso: string | null | undefined): number | null => {
  const ms = iso ? Date.parse(iso) : NaN
  return Number.isNaN(ms) ? null : ms
}
