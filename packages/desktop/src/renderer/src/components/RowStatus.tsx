import type { ReactNode } from 'react'

export type StatusLevel = 'ok' | 'warning' | 'danger' | 'progress' | 'muted'
export type RowStatus = { text: string; level: StatusLevel; update?: true }

// A settings row's one-line state: a coloured dot and its words, so colour never speaks alone.
// meta: quieter facts after it on the same line.
export function StatusDot({ status, title, meta }: { status: RowStatus; title?: string; meta?: ReactNode }) {
  return (
    <span className="agent-status" data-level={status.level} title={title} aria-live="polite">
      <span className="agent-status-dot" aria-hidden="true" />
      {status.text}
      {meta}
    </span>
  )
}
