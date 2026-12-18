import type { ChatPermissionMode } from '@antumi/protocol'

// Antumi's modes for omp, which runs with nothing asked by omp itself (--approval-mode yolo): all
// are held by Antumi's extension. ask asks in the chat before whatever readOnly would refuse;
// acceptEdits refuses edits outside the project; plan and readOnly refuse anything that would
// change something; bypass refuses nothing.
export const OMP_MODES = ['ask', 'acceptEdits', 'plan', 'readOnly', 'bypass'] as const satisfies readonly ChatPermissionMode[]
export type OmpMode = (typeof OMP_MODES)[number]
export const OMP_FENCED_MODES: readonly OmpMode[] = ['plan', 'readOnly']

// The slash command Antumi's extension adds for switching mode: omp answers it without the model.
export const OMP_MODE_COMMAND = 'antumi-mode'
