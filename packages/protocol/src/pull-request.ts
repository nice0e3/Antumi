import { z } from 'zod'
import { checkMove, type Task } from './task'

// A pull request for a task's branch in one of its repos (feature pull-requests). Core opens it on
// the host, remembers it, and keeps a copy of what the host says about it; a client never talks to
// the host itself. GitLab calls one a merge request. GitLab and CNB also support instances
// the user signed in to.

export const PULL_REQUEST_HOSTS = ['github', 'gitlab', 'cnb'] as const
export const PullRequestHostKind = z.enum(PULL_REQUEST_HOSTS)
export type PullRequestHostKind = z.infer<typeof PullRequestHostKind>

// owner: the GitHub account, or the GitLab/CNB namespace, which nests (group/sub). origin: where a GitLab
// instance other than gitlab.com is (scheme, host, port and the path it is installed under), whose
// API is `<origin>/api/v4`. CNB uses its plugin's API address. Absent for the public default sites.
export const PullRequestRepo = z.object({
  host: PullRequestHostKind,
  owner: z.string().min(1).max(500),
  name: z.string().min(1).max(255),
  origin: z.string().url().max(500).optional()
})
export type PullRequestRepo = z.infer<typeof PullRequestRepo>

// What a client reads beyond the protocol version, declared in system.hello (`reads`): core keeps
// links on a host a client does not name out of what it sends that client, as an older client's
// schema refuses them, and with them every link in the same answer.
export const PULL_REQUEST_GITLAB = 'pull-requests-gitlab'
export const PULL_REQUEST_CNB = 'pull-requests-cnb'
export const CLIENT_READS = [PULL_REQUEST_GITLAB, PULL_REQUEST_CNB] as const

// What the host calls one, in the interface's words: GitLab's are merge requests.
export const pullRequestNoun = (host: PullRequestHostKind | undefined): 'PR' | 'MR' => (host === 'gitlab' ? 'MR' : 'PR')

// CNB's public creation API has no draft field.
export const supportsDraftPullRequest = (host: PullRequestHostKind | undefined): boolean => host !== 'cnb'

// A check run or commit status on the head commit, in the terms both share.
export const PullRequestCheck = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(200),
  state: z.enum(['queued', 'running', 'success', 'failure', 'skipped', 'neutral']),
  url: z.string().max(2000).nullable(),
  completedAt: z.number().nullable(),
  // How a finished check ended as the host says it (cancelled, action_required, ...), where state
  // is too coarse to tell. Older cores leave it out.
  conclusion: z.string().max(50).optional()
})
export type PullRequestCheck = z.infer<typeof PullRequestCheck>

export const PullRequestReview = z.object({
  id: z.string().min(1).max(200),
  author: z.string().max(100),
  state: z.enum(['approved', 'changes_requested', 'commented']),
  body: z.string().max(20_000),
  submittedAt: z.number(),
  // The reviewer's standing in the repo as the host gives it (OWNER, MEMBER, COLLABORATOR, NONE, ...).
  // Older cores leave it out.
  association: z.string().max(50).optional()
})
export type PullRequestReview = z.infer<typeof PullRequestReview>

// A comment on the diff (path and line) or on the conversation (neither).
export const PullRequestComment = z.object({
  id: z.string().min(1).max(200),
  author: z.string().max(100),
  path: z.string().max(2000).nullable(),
  line: z.number().int().nullable(),
  body: z.string().max(20_000),
  url: z.string().max(2000),
  resolved: z.boolean().nullable(),
  createdAt: z.number(),
  // A comment on the diff made as part of a review, by that review's id. Older cores leave it out.
  reviewId: z.string().max(200).optional()
})
export type PullRequestComment = z.infer<typeof PullRequestComment>

export const PullRequestStatus = z.object({
  state: z.enum(['open', 'merged', 'closed']),
  draft: z.boolean(),
  title: z.string().max(500),
  headSha: z.string(),
  base: z.string(),
  // unknown while the host is still computing it, or when it did not say.
  mergeable: z.enum(['mergeable', 'conflicting', 'unknown']),
  checks: z.array(PullRequestCheck),
  reviews: z.array(PullRequestReview),
  comments: z.array(PullRequestComment),
  mergedAt: z.number().nullable(),
  updatedAt: z.number()
})
export type PullRequestStatus = z.infer<typeof PullRequestStatus>

export const PULL_REQUEST_FAILURES = ['auth-failed', 'forbidden', 'not-found', 'rate-limited', 'request-failed'] as const
export const PullRequestFailure = z.enum(PULL_REQUEST_FAILURES)
export type PullRequestFailure = z.infer<typeof PullRequestFailure>

export const PullRequestProblem = z.object({ code: PullRequestFailure, message: z.string() })
export type PullRequestProblem = z.infer<typeof PullRequestProblem>

export const PullRequestLink = z.object({
  taskId: z.string(),
  repoPath: z.string(),
  repo: PullRequestRepo,
  number: z.number().int().positive(),
  url: z.string().max(2000),
  headBranch: z.string(),
  base: z.string(),
  // What the host last said; null until first fetched.
  status: PullRequestStatus.nullable(),
  // The last fetch failed; `status` keeps what the one before it found.
  problem: PullRequestProblem.nullable(),
  fetchedAt: z.number().nullable(),
  refreshing: z.boolean()
})
export type PullRequestLink = z.infer<typeof PullRequestLink>

// Why a branch cannot have a pull request opened for it, the first that applies, in this order.
// not-github: origin is on no host Antumi can open one on (github.com, or a GitLab it has a
// credential for); the id is kept from when it was GitHub alone. auth: no credential for the host
// on this machine, which asking the host for the rest would need. existing-pr: one is open or
// merged for the branch already, given in `existing`. dirty: changes not committed, which the pull
// request would not carry. base-missing: the branch it started from is not on the remote, as a
// dependency's branch is not until pushed; `baseFallback` is the remote's default branch, offered
// instead.
export const PULL_REQUEST_BLOCKERS = ['not-github', 'detached-head', 'auth', 'head-is-default', 'existing-pr', 'dirty', 'no-commits', 'base-missing'] as const
export const PullRequestBlocker = z.enum(PULL_REQUEST_BLOCKERS)
export type PullRequestBlocker = z.infer<typeof PullRequestBlocker>

export const PullRequestEligibility = z.object({
  repoPath: z.string(),
  repo: PullRequestRepo.nullable(),
  headBranch: z.string().nullable(),
  // The base as the host names it (`main`, not `origin/main`), from where the task's branch started.
  base: z.string().nullable(),
  baseFallback: z.string().nullable(),
  // The branch has commits the remote lacks, or no upstream yet; creating pushes first.
  needsPush: z.boolean(),
  blocker: PullRequestBlocker.nullable(),
  existing: PullRequestLink.nullable(),
  // Whether the project's config asks for drafts (ProjectConfig.pullRequest.draft).
  draftDefault: z.boolean().optional()
})
export type PullRequestEligibility = z.infer<typeof PullRequestEligibility>

export const PullRequestDraft = z.object({ title: z.string(), body: z.string(), model: z.string().nullable() })
export type PullRequestDraft = z.infer<typeof PullRequestDraft>

export const PULL_REQUEST_MERGE_METHODS = ['squash', 'merge', 'rebase'] as const
export const PullRequestMergeMethod = z.enum(PULL_REQUEST_MERGE_METHODS)
export type PullRequestMergeMethod = z.infer<typeof PullRequestMergeMethod>

// The ways a host merges, the default first. GitLab squashes or not per merge; whether it rebases
// is the project's merge method, not the request's. CNB cannot atomically verify the expected head.
export function mergeMethodsFor(host: PullRequestHostKind): readonly PullRequestMergeMethod[] {
  return host === 'cnb' ? [] : host === 'gitlab' ? ['squash', 'merge'] : PULL_REQUEST_MERGE_METHODS
}

// What of a pull request is handed to the task's agent: failed checks, or review comments.
export const PullRequestHandoffKind = z.enum(['checks', 'reviews'])
export type PullRequestHandoffKind = z.infer<typeof PullRequestHandoffKind>

// Antumi's MCP tools for the agent of a task: what its pull requests stand at, and opening one,
// which the user confirms in the chat first where the agent asks nothing for MCP tools.
export const PULL_REQUEST_TOOLS = {
  status: 'antumi_pull_request_status',
  create: 'antumi_pull_request_create'
} as const

// How an agent's request to open a pull request went: opened (or found already open), waiting on
// the user, or refused by them.
export const AgentPullRequestRun = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('created'), link: PullRequestLink }),
  z.object({ outcome: z.literal('awaiting') }),
  z.object({ outcome: z.literal('denied') })
])
export type AgentPullRequestRun = z.infer<typeof AgentPullRequestRun>

export type AcceptOnMergeBlocker = 'not-finished' | 'not-merged'

// A task whose work is merged on the host can be accepted on the strength of that: it is still the
// user's move (or, by their setting, core's on their behalf), never the host's. Every repo the task
// writes to must have a merged pull request; a reference project has none.
export function checkAcceptOnMerge(task: Pick<Task, 'status' | 'repos'>, links: readonly Pick<PullRequestLink, 'repoPath' | 'status'>[]): AcceptOnMergeBlocker | null {
  if (task.status === 'pending' || checkMove(task, 'done') !== null) return 'not-finished'
  const repos = task.repos.filter((repo) => !repo.reference)
  if (repos.length === 0) return 'not-merged'
  return repos.every((repo) => links.some((link) => link.repoPath === repo.path && link.status?.state === 'merged')) ? null : 'not-merged'
}
