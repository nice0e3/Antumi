// The user's own message as it is drawn, as the Android app's message-quotes.ts: the passages of a
// reply it opens by quoting (the desktop's quote form, protocol's chat-quotes.ts), then the rest as
// plain text with its Markdown quotes (lines opening with `>`, as the to-do hand-over writes) drawn
// as quotes. Only quotes: a `>` inside a line or inside a fenced code block is text.

export interface MessageBlock {
  // text or quote
  kind: string
  text: string
}

export interface QuotedPassage {
  source: string | null
  text: string
  note: string
}

export interface QuotedMessage {
  quotes: QuotedPassage[]
  body: string
}

const MARKER = /^<!-- quote (\d+)(?: from (\S+))? -->$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const QUOTE = /^ {0,3}> ?/

// The quotes a message opens with, and the rest of it. A message that does not open with a marker
// is all body, Markdown quotes and all.
export function parseQuotes(message: string): QuotedMessage {
  const lines = message.split('\n')
  const quotes: QuotedPassage[] = []
  let at = 0
  while (at < lines.length) {
    const marker = MARKER.exec(lines[at].trim())
    if (marker === null) break
    at++
    const passage: string[] = []
    while (at < lines.length && lines[at].startsWith('>')) {
      passage.push(lines[at].replace(/^> ?/, ''))
      at++
    }
    let blank = 0
    while (at < lines.length && lines[at].trim() === '') {
      blank++
      at++
    }
    // One empty line before a line that opens no quote: that line is the note.
    let note = ''
    if (blank === 1 && at < lines.length && !MARKER.test(lines[at].trim())) {
      note = lines[at].trim()
      at++
      while (at < lines.length && lines[at].trim() === '') at++
    }
    quotes.push({ source: marker[2] !== undefined ? marker[2] : null, text: passage.join('\n').trim(), note: note })
  }
  if (quotes.length === 0) return { quotes: quotes, body: message }
  return { quotes: quotes, body: lines.slice(at).join('\n').trim() }
}

export function messageBlocks(message: string): MessageBlock[] {
  const blocks: MessageBlock[] = []
  let fence: string | null = null
  let lines: string[] = []
  let kind = 'text'
  const close = (): void => {
    const text = kind === 'quote' ? lines.join('\n').trim() : lines.join('\n').replace(/^\s*\n|\n\s*$/g, '')
    if (text.trim().length > 0) blocks.push({ kind: kind, text: text })
    lines = []
  }
  for (const line of message.split('\n')) {
    const found = FENCE.exec(line)
    const opens = found !== null ? found[1] : null
    if (fence !== null) {
      // A fence closes on a run of the same mark at least as long.
      if (opens !== null && opens[0] === fence[0] && opens.length >= fence.length) fence = null
    } else if (opens !== null) fence = opens
    const quoted = fence === null && opens === null && QUOTE.test(line)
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
