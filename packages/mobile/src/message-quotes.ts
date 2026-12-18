// The user's own message as it is drawn: plain text, with its Markdown quotes (lines opening with
// `>`, as the to-do hand-over writes) drawn as quotes. Only quotes: the rest stays as written, and
// a `>` inside a line or inside a fenced code block is text.

export type MessageBlock = { kind: 'text' | 'quote'; text: string }

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const QUOTE = /^ {0,3}> ?/

export function messageBlocks(message: string): MessageBlock[] {
  const blocks: MessageBlock[] = []
  let fence: string | null = null
  let lines: string[] = []
  let kind: MessageBlock['kind'] = 'text'
  const close = () => {
    const text = kind === 'quote' ? lines.join('\n').trim() : lines.join('\n').replace(/^\s*\n|\n\s*$/g, '')
    if (text.trim()) blocks.push({ kind, text })
    lines = []
  }
  for (const line of message.split('\n')) {
    const opens = FENCE.exec(line)?.[1]
    if (fence) {
      // A fence closes on a run of the same mark at least as long.
      if (opens && opens[0] === fence[0] && opens.length >= fence.length) fence = null
    } else if (opens) fence = opens
    const quoted = !fence && !opens && QUOTE.test(line)
    const next = quoted ? 'quote' : 'text'
    if (next !== kind) {
      close()
      kind = next
    }
    lines.push(quoted ? line.replace(QUOTE, '') : line)
  }
  close()
  return blocks
}
