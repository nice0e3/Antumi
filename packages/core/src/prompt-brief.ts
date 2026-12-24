// Long prompt documents are saved as read-only files outside the worktree: the prompt keeps a
// bounded digest and the path, and the agent reads the sections it needs. This keeps ordinary
// tasks inline while bounding every dispatched prompt.
export const PROMPT_BRIEF_INLINE_LIMIT = 3200

// A prompt's task document: text is the whole document when short, else the digest; path is set
// when the full document was written to disk.
export type PromptDocument = { text: string; path?: string }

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

// What a prompt says in place of a long document.
export function promptBriefNotice(path: string, digest: string): string {
  return [
    '这份任务内容较长，完整原文已保存为只读文件：',
    path,
    '开始前请先读取该文件，按其中的内容完成工作。先看下面的标题索引，按需阅读与当前工作相关的章节，不要一次通读或复述全文。',
    '开头摘要与标题索引：',
    digest
  ].join('\n')
}
