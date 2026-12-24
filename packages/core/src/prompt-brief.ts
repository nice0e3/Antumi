import {
  BRIEF_PRIORITIES,
  BRIEF_PRIORITY_LABELS,
  MAX_BRIEF_ITEMS,
  MAX_BRIEF_NOTES,
  MAX_BRIEF_NOTE,
  MAX_BRIEF_TITLE,
  TASK_BRIEF_TOOLS,
  briefCounts,
  type BriefItem,
  type BriefItemDraft,
  type BriefPriority,
  type BriefProgress,
  type BriefSnapshot
} from '@antumi/protocol'

// Long prompt documents are saved as files outside the worktree: the prompt keeps a bounded
// digest and the path, and the agent reads the sections it needs. Even a short task document is
// saved as a brief file, because the file also carries its prioritized checklist and progress.
export const PROMPT_BRIEF_INLINE_LIMIT = 3200

// A prompt's task document: text is the whole document when short, else the digest; path is set
// when the document was written to disk. compacted is false when the full document stays inline;
// progress is the saved checklist state, present whenever the document has a brief file.
export type PromptDocument = {
  text: string
  path?: string
  compacted?: boolean
  progress?: BriefProgress
}

export function compactPromptDocument(document: string, limit = PROMPT_BRIEF_INLINE_LIMIT): { text: string; compacted: boolean } {
  if (document.length <= limit) return { text: document, compacted: false }
  const lines = document.split('\n')
  let headings = ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (!/^#{1,6}\s/.test(trimmed)) continue
    const row = `${trimmed.slice(0, 160)}\n`
    if (headings.length + row.length > Math.floor(limit * 0.35)) break
    headings += row
  }
  const marker = '\n\n…（内容过长，已省略其余原文；完整内容见任务说明书文件，请按需查阅相关章节）'
  const headingBlock = headings ? `\n\n【文档标题索引】\n${headings.trimEnd()}` : ''
  const budget = Math.max(400, limit - headingBlock.length - marker.length)
  return {
    text: `${document.slice(0, budget).trimEnd()}${headingBlock}${marker}`,
    compacted: true
  }
}

const clip = (text: string, max: number): string => {
  const clean = text.trim()
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 1))}…`
}

const normalizedTitle = (title: string): string => title.trim().replace(/\s+/g, ' ').toLowerCase()
const briefItemKey = (priority: BriefPriority, title: string): string => `${priority}\0${normalizedTitle(title)}`

function priorityMention(text: string): BriefPriority | null {
  const explicit = /(?:^|[^A-Za-z0-9])P([0-2])(?![0-9])/i.exec(text)
  if (explicit) return `P${explicit[1]}` as BriefPriority
  if (/必须|阻塞|核心|关键|紧急|最高优先/.test(text)) return 'P0'
  if (/可选|次要|后续|加分|非必须|以后/.test(text)) return 'P2'
  if (/重要|主要|应该|必要|优先/.test(text)) return 'P1'
  return null
}

// A priority written in front of an item, like "[P0] ..." or "P1: ...", is both its priority
// and a label that should not stay in its title.
function leadingPriority(text: string): { text: string; priority: BriefPriority | null } {
  const clean = text.trim()
  const match = /^(?:\[(P[0-2])\]|\((P[0-2])\)|(P[0-2])\s*[：:·.\-—]\s*|(P[0-2])\s+)(.*)$/i.exec(clean)
  if (!match) return { text: clean, priority: null }
  const priority = (match[1] ?? match[2] ?? match[3] ?? match[4])!.toUpperCase() as BriefPriority
  const rest = match[5]!.trim()
  return rest ? { text: rest, priority } : { text: clean, priority: null }
}

function splitVerify(text: string): { title: string; verify: string | null } {
  const match = /[（(]\s*(?:验收(?:标准)?|完成标准)[：:]\s*([^）)]+)[）)]\s*$/.exec(text)
  if (!match) return { title: text.trim(), verify: null }
  const title = text.slice(0, match.index).trim()
  const verify = clip(match[1]!, MAX_BRIEF_NOTE)
  return { title: title || text.trim(), verify: verify || null }
}

const SKIP_SECTION = /^(?:涉及的文件|修改文件|改动文件|文件清单|文件列表|涉及文件|任务上下文|工作上下文|任务背景|背景|依赖|依赖关系|仓库|项目|环境|分支|参考项目|风险|注意事项|非目标|不在范围|约束)/

function previousMatcher(previous: readonly BriefItem[]): (priority: BriefPriority, title: string) => BriefItem | undefined {
  const byKey = new Map<string, BriefItem>()
  const byTitle = new Map<string, BriefItem>()
  for (const item of previous) {
    byKey.set(briefItemKey(item.priority, item.title), item)
    const key = normalizedTitle(item.title)
    if (!byTitle.has(key)) byTitle.set(key, item)
  }
  return (priority, title) => byKey.get(briefItemKey(priority, title)) ?? byTitle.get(normalizedTitle(title))
}

type BriefItemSeed = Pick<BriefItem, 'priority' | 'title' | 'verify' | 'done' | 'note' | 'doneAt'>

function reindexBriefItems(seeds: readonly BriefItemSeed[]): BriefItem[] {
  const ordered = BRIEF_PRIORITIES.flatMap((priority) => seeds.filter((seed) => seed.priority === priority)).slice(0, MAX_BRIEF_ITEMS)
  const counters: Record<BriefPriority, number> = { P0: 0, P1: 0, P2: 0 }
  return ordered.map((seed) => {
    counters[seed.priority]++
    return {
      id: `${seed.priority}-${counters[seed.priority]}`,
      priority: seed.priority,
      title: seed.title,
      verify: seed.verify,
      done: seed.done,
      note: seed.note,
      doneAt: seed.doneAt
    }
  })
}

// Reads checklist items out of a task document: checkbox and numbered items anywhere, and
// bullets under a priority heading. A document with no lists still gets a brief, and the agent
// splits it with task_brief_plan before starting.
export function extractBriefItems(document: string): BriefItem[] {
  const seeds: BriefItemSeed[] = []
  const seen = new Set<string>()
  let inFence = false
  let skipping = false
  let headingPriority: BriefPriority | null = null
  for (const rawLine of document.split('\n')) {
    const line = rawLine.trimEnd()
    if (line.trim().startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const headingMatch = /^#{1,6}\s+(.*\S)\s*$/.exec(line.trim())
    if (headingMatch) {
      const heading = headingMatch[1]!.trim()
      skipping = SKIP_SECTION.test(heading)
      headingPriority = skipping ? null : priorityMention(heading)
      continue
    }
    if (skipping) continue
    const bullet = /^\s*(?:(?:[-*+])|(?:\d+[.)、]))\s+(?:\[([ xX])\]\s+)?(.+?)\s*$/.exec(line)
    if (!bullet) continue
    const checkbox = bullet[1]
    const numbered = /^\s*\d+[.)、]\s+/.test(line)
    const paragraph = bullet[2]!.trim()
    if (!paragraph) continue
    const leading = leadingPriority(paragraph)
    const mention = leading.priority ?? priorityMention(paragraph)
    if (checkbox === undefined && !numbered && mention === null && headingPriority === null) continue
    const priority = mention ?? headingPriority ?? 'P1'
    const parts = splitVerify(leading.text)
    const title = clip(parts.title.replace(/\s+/g, ' '), MAX_BRIEF_TITLE)
    if (!title) continue
    const key = briefItemKey(priority, title)
    if (seen.has(key)) continue
    seen.add(key)
    seeds.push({
      priority,
      title,
      verify: parts.verify,
      done: checkbox?.toLowerCase() === 'x',
      note: null,
      doneAt: null
    })
    if (seeds.length >= MAX_BRIEF_ITEMS) break
  }
  return reindexBriefItems(seeds)
}

// A brief's base document is regenerated on every start or phase change. Keep the ticks and
// notes of items that are still there, and keep any previous items the new base no longer lists.
export function mergeBriefItems(extracted: readonly BriefItem[], previous: readonly BriefItem[]): BriefItem[] {
  const matchPrevious = previousMatcher(previous)
  const used = new Set<BriefItem>()
  const merged: BriefItemSeed[] = []
  const titles = new Set<string>()
  for (const item of extracted) {
    const match = matchPrevious(item.priority, item.title)
    if (match) used.add(match)
    titles.add(normalizedTitle(item.title))
    merged.push({
      priority: item.priority,
      title: item.title,
      verify: item.verify ?? match?.verify ?? null,
      done: match?.done ?? item.done,
      note: match?.note ?? null,
      doneAt: match?.doneAt ?? null
    })
  }
  for (const item of previous) {
    if (used.has(item) || titles.has(normalizedTitle(item.title))) continue
    merged.push({ priority: item.priority, title: item.title, verify: item.verify, done: item.done, note: item.note, doneAt: item.doneAt })
  }
  return reindexBriefItems(merged)
}

// Turns the agent's prioritized plan into the checklist. Matching items keep their tick, note
// and done time; everything else starts unchecked.
export function draftBriefItems(drafts: readonly BriefItemDraft[], previous: readonly BriefItem[] = []): BriefItem[] {
  const matchPrevious = previousMatcher(previous)
  const seen = new Set<string>()
  const seeds: BriefItemSeed[] = []
  for (const draft of drafts) {
    const priority = draft.priority ?? 'P1'
    const title = clip(draft.title.replace(/\s+/g, ' '), MAX_BRIEF_TITLE)
    if (!title) continue
    const key = briefItemKey(priority, title)
    if (seen.has(key)) continue
    seen.add(key)
    const match = matchPrevious(priority, title)
    const verifyText = draft.verify?.trim() || match?.verify || ''
    seeds.push({
      priority,
      title,
      verify: verifyText ? clip(verifyText, MAX_BRIEF_NOTE) : null,
      done: match?.done ?? false,
      note: match?.note ?? null,
      doneAt: match?.doneAt ?? null
    })
  }
  return reindexBriefItems(seeds)
}

function formatBriefTime(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function briefProgressLine(progress: Pick<BriefProgress, 'items'>): string {
  const counts = briefCounts(progress)
  return `当前进度：已完成 ${counts.done}/${counts.total}${counts.total ? `（${counts.percent}%）` : ''}${counts.next
    ? `；下一步 ${counts.next.id} ${counts.next.title}`
    : counts.total ? '；全部已完成' : '；执行清单待拆分'}。`
}

function briefUsageNote(progress?: BriefProgress): string {
  const lines = [
    `这份任务说明书包含按优先级划分的执行清单和已保存进度。开始或中断后再来时，先用 ${TASK_BRIEF_TOOLS.status} 或读取任务说明书文件查看已完成项，从第一个未勾选的小任务继续，不要重复已完成的工作。`,
    `每完成一个小任务，调用 ${TASK_BRIEF_TOOLS.check} 把对应项打勾并写明验证结果；清单为空或不够细时，先用 ${TASK_BRIEF_TOOLS.plan} 按 P0（必须完成）/P1（重要）/P2（可选）拆成可独立验收的小任务。`
  ]
  if (progress) lines.push(briefProgressLine(progress))
  return lines.join('\n')
}

export function renderBriefProgress(progress: BriefProgress): string {
  const counts = briefCounts(progress)
  const lines = [
    '## 进度概览',
    `- 已完成：${counts.done}/${counts.total}${counts.total ? `（${counts.percent}%）` : ''}`,
    `- 下一步：${counts.next
      ? `**${counts.next.id}** ${counts.next.title}`
      : counts.total ? '无（全部已完成）' : `还没有执行清单，请先调用 ${TASK_BRIEF_TOOLS.plan} 按 P0/P1/P2 拆分`}`,
    `- 最近更新：${formatBriefTime(progress.updatedAt)}`,
    '',
    '## 执行清单（按优先级勾选）'
  ]
  if (progress.items.length === 0) lines.push('（还没有拆分的执行清单）')
  for (const priority of BRIEF_PRIORITIES) {
    const items = progress.items.filter((item) => item.priority === priority)
    if (items.length === 0) continue
    lines.push('', `### ${priority} · ${BRIEF_PRIORITY_LABELS[priority]}（${items.filter((item) => item.done).length}/${items.length}）`)
    for (const item of items) {
      const details = [item.verify ? `验收：${item.verify}` : '', item.note ? `备注：${item.note}` : ''].filter(Boolean)
      lines.push(`- [${item.done ? 'x' : ' '}] **${item.id}** ${item.title}${details.length ? `（${details.join('；')}）` : ''}`)
    }
  }
  lines.push('', '## 进度记录')
  const notes = progress.notes.slice(-20)
  if (notes.length === 0) lines.push('（还没有进度记录）')
  else for (const note of notes) lines.push(`- ${formatBriefTime(note.at)}${note.itemId ? ` · ${note.itemId}` : ''}：${note.text}`)
  return lines.join('\n')
}

export function renderBriefDocument(base: string, progress: BriefProgress): string {
  return [
    '# 任务说明书 · 进度',
    renderBriefProgress(progress),
    '---',
    '# 任务说明书 · 原文',
    base.trim()
  ].join('\n\n') + '\n'
}

export function briefSnapshotText(snapshot: BriefSnapshot): string {
  return [
    `任务说明书文件：${snapshot.path}`,
    renderBriefProgress(snapshot.progress),
    `保存进度：每完成一项调用 ${TASK_BRIEF_TOOLS.check} 打勾并写明验证结果；需要调整清单用 ${TASK_BRIEF_TOOLS.plan}。`
  ].join('\n\n')
}

// What a prompt says in place of a long document.
export function promptBriefNotice(path: string, digest: string, options: { compacted?: boolean; progress?: BriefProgress } = {}): string {
  const compacted = options.compacted ?? true
  return [
    '这份任务内容较长，完整原文已保存为任务说明书文件：',
    path,
    compacted
      ? '开始前请先读取该文件，按其中的内容完成工作。先看下面的标题索引，按需阅读与当前工作相关的章节，不要一次通读或复述全文。'
      : '开始前请先读取该文件，按其中的内容完成工作。',
    briefUsageNote(options.progress),
    '开头摘要与标题索引：',
    digest
  ].join('\n')
}

// A short document stays inline; only the brief file's location and progress instructions are added.
export function inlinePromptBriefNotice(path: string, document: string, progress?: BriefProgress): string {
  return [
    document,
    '',
    '---',
    `任务说明书文件：${path}`,
    briefUsageNote(progress)
  ].join('\n')
}

export function promptDocumentText(document: PromptDocument): string {
  if (!document.path) return document.text
  return document.compacted === false
    ? inlinePromptBriefNotice(document.path, document.text, document.progress)
    : promptBriefNotice(document.path, document.text, { compacted: true, progress: document.progress })
}

// Keeps the state file bounded when a long task records many progress updates.
export function appendBriefNote(progress: BriefProgress, note: BriefProgress['notes'][number]): BriefProgress['notes'] {
  return [...progress.notes, note].slice(-MAX_BRIEF_NOTES)
}
