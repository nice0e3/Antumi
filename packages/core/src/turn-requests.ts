import type { ChatModelRequest } from '@antumi/protocol'

export type RequestDraft = {
  startedAt: number | null
  firstTextAt: number | null
  streamEndedAt: number | null
  firstOutputAt: number | null
  lastOutputAt: number | null
  hadThinking: boolean
  hadToolCall: boolean
  // Whether the adapter has been told when a tool's input was being written. An adapter that sees no such
  // moment cannot say how long the call took to write, and its request is left out of an average.
  toolOutputTimed: boolean
  outputTokens: number | null
  reportedOutputTokens?: number
}

export function createRequestDraft(startedAt: number | null): RequestDraft {
  return {
    startedAt,
    firstTextAt: null,
    streamEndedAt: null,
    firstOutputAt: null,
    lastOutputAt: null,
    hadThinking: false,
    hadToolCall: false,
    toolOutputTimed: false,
    outputTokens: null
  }
}

export function recordVisibleText(draft: RequestDraft, text: string, at: number): void {
  if (!text) return
  draft.firstTextAt ??= at
  draft.streamEndedAt = at
}

// The request wrote something at this moment: a reply, a thought or a tool's input alike. How long it
// spent writing runs from its first such moment, so waiting on a first token is not writing.
export function recordOutput(draft: RequestDraft, at: number): void {
  draft.firstOutputAt ??= at
  draft.lastOutputAt = at
}

// A tool's input was being written at this moment, which an adapter that sees it arrive as it arrives can
// only learn from the stream itself. Recording it as output, and as output whose writing was timed, is what
// keeps a request that called a tool in the average a finished turn reports.
export function recordToolOutput(draft: RequestDraft, at: number): void {
  draft.toolOutputTimed = true
  recordOutput(draft, at)
}

// Resolves visible-text output tokens when reported output tokens include thinking tokens
// (Claude, Codex, Pi, ZCode).
export function visibleOutputTokens(options: {
  totalOutput: number | null | undefined
  thinkingTokens?: number | null | undefined
  hadThinking: boolean
  hadToolCall: boolean
}): number | null {
  const { totalOutput, thinkingTokens, hadThinking, hadToolCall } = options
  if (hadToolCall || totalOutput == null || !Number.isFinite(totalOutput) || totalOutput <= 0) return null
  if (thinkingTokens != null && Number.isFinite(thinkingTokens) && thinkingTokens >= 0) {
    const visible = totalOutput - thinkingTokens
    return visible > 0 ? visible : null
  }
  if (hadThinking) return null
  return totalOutput
}

// Resolves visible-text output tokens when reply output tokens exclude thoughtTokens (ACP),
// rejecting cases where thinking streamed without a separate thoughtTokens count (e.g. OpenCode).
export function separateOutputTokens(options: {
  replyOutput: number | null | undefined
  thoughtTokens: number | null | undefined
  hadThinking: boolean
  hadToolCall: boolean
}): number | null {
  const { replyOutput, thoughtTokens, hadThinking, hadToolCall } = options
  if (hadToolCall || replyOutput == null || !Number.isFinite(replyOutput) || replyOutput <= 0) return null
  if (hadThinking && thoughtTokens == null) return null
  return replyOutput
}

export function finalizeRequestDraft(draft: RequestDraft): ChatModelRequest {
  const { firstTextAt, streamEndedAt, hadToolCall, reportedOutputTokens } = draft
  const outputTokens = hadToolCall ? null : draft.outputTokens
  let tpsUnavailable: ChatModelRequest['tpsUnavailable']
  if (firstTextAt === null) tpsUnavailable = hadToolCall ? 'tool-only' : 'no-text-stream'
  else if (hadToolCall) tpsUnavailable = 'mixed-with-tools'
  else if (streamEndedAt === null || streamEndedAt <= firstTextAt) tpsUnavailable = 'no-stream-duration'
  else if (outputTokens === null) tpsUnavailable = 'no-text-tokens'
  // Where an adapter saw the request's tool input arrive as it arrived, that moment is part of the writing it
  // timed. Where it did not, only the reply's own window is known and the call's input went untimed, so the
  // request reports no writing time at all and an average is taken over the requests that have one.
  const { firstOutputAt, lastOutputAt, toolOutputTimed } = draft
  const generationMs = firstOutputAt !== null && lastOutputAt !== null && lastOutputAt > firstOutputAt
    && (!hadToolCall || toolOutputTimed)
    ? Math.round(lastOutputAt - firstOutputAt)
    : undefined
  return {
    startedAt: draft.startedAt,
    firstTextAt,
    streamEndedAt,
    outputTokens,
    ...(generationMs !== undefined ? { generationMs } : {}),
    ...(reportedOutputTokens !== undefined && Number.isSafeInteger(reportedOutputTokens) && reportedOutputTokens >= 0 ? { reportedOutputTokens } : {}),
    ...(tpsUnavailable ? { tpsUnavailable } : {})
  }
}

// Whether a finished request has an observable visible-text stream window but lacks output tokens.
export function canEnrichRequestOutput(
  request: ChatModelRequest | undefined
): request is ChatModelRequest & { firstTextAt: number; streamEndedAt: number; outputTokens: null } {
  return request !== undefined
    && request.outputTokens === null
    && (request.tpsUnavailable === undefined || request.tpsUnavailable === 'no-text-tokens')
    && request.firstTextAt !== null
    && request.streamEndedAt !== null
    && request.streamEndedAt > request.firstTextAt
}
