import { outputTps, type ChatItem } from '@antumi/protocol'

// What a reply is worth in tokens, counted from the text on screen: an agent's own usage arrives at the end
// of its turn, while the words keep arriving the whole time. A Han, kana or Hangul character runs close to a
// token on its own, and four Latin letters run to one.
//
// A character count is an estimate, not the agent's own usage, so what it comes to is marked as one while the
// turn runs; the number a finished turn reports is divided by the time the agent itself spent writing.
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

const NARROW_PER_TOKEN = 4

// The speed a reply is being written at right now, over a short window. An average over the whole turn, which
// is what a finished turn reports, says nothing about how fast it is going this second.
const WINDOW_MS = 3_000
const IDLE_MS = 2_000
const MIN_SPAN_MS = 750

type Counts = { wide: number; narrow: number }
type Sample = { tokens: number; at: number }
type Counted = Counts & { length: number }

export function estimateOutputTokens(text: string): number {
  return tokens(countCharacters(text))
}

function countCharacters(text: string): Counts {
  let wide = 0
  let narrow = 0
  for (const character of text) {
    if (WIDE.test(character)) wide++
    else narrow++
  }
  return { wide, narrow }
}

function tokens(counts: Counts): number {
  return Math.ceil(counts.wide + counts.narrow / NARROW_PER_TOKEN)
}

// The tokens a running turn has written, thinking included. Only the part of an item that grew since the last
// count is scanned, so a long reply costs no more per delta than a short one.
export class RunningOutputTokens {
  // What has been counted of each item, and how much of it there was.
  private seen = new Map<string, Counted>()

  count(items: readonly ChatItem[]): number {
    const last = items.findLastIndex((item) => item.kind === 'turn')
    const running = items.slice(last + 1)
    const live = new Set(running.filter(isOutput).map((item) => item.id))
    for (const id of this.seen.keys()) {
      if (!live.has(id)) this.seen.delete(id)
    }

    let wide = 0
    let narrow = 0
    for (const item of running) {
      if (!isOutput(item)) continue
      const before = this.seen.get(item.id)
      // Text an agent rewrites rather than appends to has no tail to count, so it starts afresh.
      const known = before !== undefined && before.length <= item.text.length ? before : { length: 0, wide: 0, narrow: 0 }
      const added = countCharacters(item.text.slice(known.length))
      const counted: Counted = { length: item.text.length, wide: known.wide + added.wide, narrow: known.narrow + added.narrow }
      this.seen.set(item.id, counted)
      wide += counted.wide
      narrow += counted.narrow
    }

    return tokens({ wide, narrow })
  }
}

// The two kinds a reply arrives in: what the agent wrote, and what it thought before writing it.
function isOutput(item: ChatItem): item is Extract<ChatItem, { kind: 'assistant' | 'reasoning' }> {
  return item.kind === 'assistant' || item.kind === 'reasoning'
}

// The speed a reply is being written at right now.
export class LiveOutputRate {
  private samples: Sample[] = []

  constructor(
    private readonly windowMs = WINDOW_MS,
    private readonly idleMs = IDLE_MS,
    private readonly minSpanMs = MIN_SPAN_MS
  ) {}

  reset(): void {
    this.samples = []
  }

  // What the agent has written so far, at the moment it was counted.
  sample(tokens: number, at: number): void {
    if (!Number.isFinite(tokens) || tokens < 0) return
    const last = this.samples.at(-1)
    // A count smaller than the last one is a new turn, and the last turn's rate says nothing about it.
    const kept = last !== undefined && tokens >= last.tokens ? this.samples : []
    kept.push({ tokens, at })
    const from = at - this.windowMs
    this.samples = kept.filter((sample) => sample.at >= from)
  }

  speed(now: number): number | null {
    const first = this.samples[0]
    const last = this.samples.at(-1)
    if (first === undefined || last === undefined) return null
    // A window too short to mean anything, and a reply that stopped arriving, both read as no speed.
    if (last.at - first.at < this.minSpanMs) return null
    if (now - last.at > this.idleMs) return null
    return outputTps(last.tokens - first.tokens, last.at - first.at)
  }
}

// What the working line shows of a running turn. The count is the larger of the agent's report and the
// screen's estimate; the speed is the screen's alone. A report lands in steps, Claude's as each block ends and
// Codex's as each request does, so a rate over it would read a whole tool call's input as written in the last
// instant.
export class WorkingOutput {
  private readonly rate = new LiveOutputRate()
  private tokens = 0

  reset(): void {
    this.rate.reset()
    this.tokens = 0
  }

  sample(reported: number | null | undefined, onScreen: number | null | undefined, at: number): void {
    this.tokens = Math.max(reported ?? 0, onScreen ?? 0)
    this.rate.sample(onScreen ?? 0, at)
  }

  read(now: number): { tokens: number; speed: number | null } {
    return { tokens: this.tokens, speed: this.rate.speed(now) }
  }
}
