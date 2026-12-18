import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
  DANMAKU_TONES,
  DanmakuCorpusEntry,
  DanmakuCorpusInfo,
  MAX_DANMAKU_CORPUS_LINES,
  type DanmakuCorpusParams,
  type DanmakuTone
} from '@antumi/protocol'

const CorpusFile = z.object({
  version: z.literal(1),
  entries: z.array(DanmakuCorpusEntry)
})

export type DanmakuCorpusLine = Omit<DanmakuCorpusEntry, 'tone' | 'createdAt'>

function toneFile(dir: string, tone: DanmakuTone): string {
  return path.join(dir, `${tone}.json`)
}

// The same line for another persona is another line.
function sameLine(entry: Pick<DanmakuCorpusEntry, 'text' | 'persona'>): string {
  return `${entry.persona ?? ''}\n${entry.text.trim().toLowerCase()}`
}

// Danmaku lines kept to play again at no cost, one file per tone under ~/.antumi/danmaku, each the
// newest MAX_DANMAKU_CORPUS_LINES, oldest first. Changes run one at a time.
export class DanmakuCorpusStore {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  inspect(params: DanmakuCorpusParams = {}): Promise<DanmakuCorpusInfo> {
    return this.serially(() => this.inspectUnlocked(params))
  }

  append(tone: DanmakuTone, lines: readonly DanmakuCorpusLine[]): Promise<{ added: number; total: number }> {
    return this.serially(async () => {
      const entries = await this.read(tone)
      const seen = new Set(entries.map(sameLine))
      const createdAt = this.now()
      let added = 0
      for (const line of lines) {
        if (seen.has(sameLine(line))) continue
        seen.add(sameLine(line))
        entries.push({ ...line, tone, createdAt })
        added++
      }
      const kept = entries.slice(-MAX_DANMAKU_CORPUS_LINES)
      if (added > 0) await this.write(tone, kept)
      return { added, total: kept.length }
    })
  }

  clear(tone?: DanmakuTone): Promise<DanmakuCorpusInfo> {
    return this.serially(async () => {
      for (const each of tone ? [tone] : DANMAKU_TONES) await unlink(toneFile(this.dir, each)).catch(() => {})
      return this.inspectUnlocked({ tone })
    })
  }

  private serially<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }

  private async inspectUnlocked({ tone, persona, limit }: DanmakuCorpusParams): Promise<DanmakuCorpusInfo> {
    const tones = await Promise.all(DANMAKU_TONES.map(async (each) => ({ tone: each, entries: await this.read(each), bytes: await this.size(each) })))
    const byTone = DanmakuCorpusInfo.shape.byTone.parse(Object.fromEntries(tones.map((each) => [each.tone, each.entries.length])))
    const pool = tones
      .filter((each) => !tone || each.tone === tone)
      .flatMap((each) => each.entries)
      .filter((entry) => !persona || entry.tone !== 'custom' || entry.persona === persona)
    // Files are oldest first: reversed, lines written together stay newest first too.
    const entries = pool.reverse().sort((a, b) => b.createdAt - a.createdAt)
    return {
      dir: this.dir,
      totalBytes: tones.reduce((sum, each) => sum + each.bytes, 0),
      totalLines: tones.reduce((sum, each) => sum + each.entries.length, 0),
      byTone,
      entries: limit === undefined ? entries : entries.slice(0, limit)
    }
  }

  private async read(tone: DanmakuTone): Promise<DanmakuCorpusEntry[]> {
    try {
      const parsed = CorpusFile.safeParse(JSON.parse(await readFile(toneFile(this.dir, tone), 'utf8')))
      return parsed.success ? parsed.data.entries : []
    } catch {
      return []
    }
  }

  private async size(tone: DanmakuTone): Promise<number> {
    return (await stat(toneFile(this.dir, tone)).catch(() => null))?.size ?? 0
  }

  private async write(tone: DanmakuTone, entries: readonly DanmakuCorpusEntry[]): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    const file = toneFile(this.dir, tone)
    const tmp = `${file}.tmp.${process.pid}.${this.now()}`
    await writeFile(tmp, JSON.stringify({ version: 1, entries }), 'utf8')
    await rename(tmp, file)
  }
}
