import type { ChangedFile } from '@antumi/protocol'
import { orderedChangedFiles } from './changed-file-tree'

export type DiffFileNavigation = {
  // Zero-based position in the ordered file list.
  index: number
  total: number
  onPrevious: (() => void) | null
  onNext: (() => void) | null
}

export type ProjectChangedFile = { project: string; file: string }

// Mirrors CommitFiles's visual grouping: files sharing a directory stay together in first-seen folder order.
export function groupCommitFiles(files: readonly ChangedFile[]): [string, ChangedFile[]][] {
  const folders = new Map<string, ChangedFile[]>()
  for (const file of files) {
    const slash = file.path.lastIndexOf('/')
    const folder = slash >= 0 ? file.path.slice(0, slash) : ''
    const existing = folders.get(folder)
    if (existing) existing.push(file)
    else folders.set(folder, [file])
  }
  return [...folders]
}

export function orderedCommitFiles(files: readonly ChangedFile[]): string[] {
  return groupCommitFiles(files).flatMap(([, entries]) => entries.map((entry) => entry.path))
}

export function flattenInspectorChanges(
  groups: readonly { project: string; files: readonly ChangedFile[] }[],
  view: 'list' | 'tree'
): ProjectChangedFile[] {
  return groups.flatMap((group) =>
    orderedChangedFiles(group.files, view).map((entry) => ({ project: group.project, file: entry.path }))
  )
}

export function createDiffFileNavigation<T>(
  entries: readonly T[],
  index: number,
  onSelect: (entry: T) => void
): DiffFileNavigation | null {
  if (entries.length <= 1 || index < 0 || index >= entries.length) return null
  const previous = index > 0 ? entries[index - 1] : undefined
  const next = index < entries.length - 1 ? entries[index + 1] : undefined
  return {
    index,
    total: entries.length,
    onPrevious: previous !== undefined ? () => onSelect(previous) : null,
    onNext: next !== undefined ? () => onSelect(next) : null
  }
}

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset'])

function isEditableElement(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  if (target.closest('textarea, select, [contenteditable]:not([contenteditable="false"]), .xterm, .cm-editor')) return true
  const input = target.closest('input')
  if (!input) return false
  return !NON_TEXT_INPUTS.has(input.getAttribute('type')?.toLowerCase() ?? '')
}

// Keys typed into a field, an editor or a terminal are theirs, not the diff's.
export function typingTarget(target: EventTarget | null, activeElement: EventTarget | null): boolean {
  return isEditableElement(target) || isEditableElement(activeElement)
}

type DiffNavElement = {
  getClientRects(): { length: number }
  closest(selector: string): DiffNavElement | null
  querySelector(selector: string): DiffNavElement | null
  ownerDocument?: { querySelectorAll(selector: string): Iterable<DiffNavElement> } | null
}

function isDiffNavElement(node: unknown): node is DiffNavElement {
  return typeof Element !== 'undefined' && node instanceof Element
}

function ownerDiffOf(node: EventTarget | null): DiffNavElement | null {
  if (!isDiffNavElement(node)) return null
  return node.closest('.file-diff[data-diff-nav]') ?? node.closest('.side-panel')?.querySelector('.file-diff[data-diff-nav]') ?? null
}

// When both the main inspector and the docked Git panel show a diff at once, route Alt+Arrow
// exclusively to the focused diff/panel; fall back globally only when a single diff is visible.
export function ownsDiffNavigation(
  diffElement: DiffNavElement | null,
  target: EventTarget | null,
  activeElement: EventTarget | null
): boolean {
  if (!diffElement || !diffElement.getClientRects().length) return false
  const owned = ownerDiffOf(target) ?? ownerDiffOf(activeElement)
  if (owned) return owned === diffElement
  const ownerDocument = diffElement.ownerDocument
  if (!ownerDocument) return true
  const visible = [...ownerDocument.querySelectorAll('.file-diff[data-diff-nav]')].filter((el) => el.getClientRects().length > 0)
  return visible.length === 1 && visible[0] === diffElement
}
