// One-off fixture recorder: RUN_HERMES_RECORD=1 npx vitest run src/agents/hermes/hermes-record.test.ts
// Spawns the real `hermes acp`, runs one turn with a command approval, then a session/load resume,
// and writes the frame log to fixtures/. Not part of the normal suite (no CLI, no credentials needed).
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AcpDriver } from '../acp/acp-driver'
import { hermesDialect } from './hermes-dialect'
import type { ChatItem } from '@antumi/protocol'

const record = process.env.RUN_HERMES_RECORD === '1' || process.env.RUN_HERMES_RECORD === 'approval'
const APPROVAL_PROMPT = '用 write_file 工具把内容 antumi 写入 /tmp/antumi-edit-test.txt，然后只回复 OK。'
const PROMPT = '用 terminal 工具运行 echo antumi-hermes-smoke 这条命令，然后只回复 DONE。'
const HERE = new URL('.', import.meta.url).pathname
const CWD = process.cwd()

type Frame = Record<string, unknown>
type Log = { dir: 'in' | 'out'; at: number; frame: Frame }

function sanitize(text: string): string {
  return text
    .replace(/\/(home|Users)\/[^/"]+/g, '/home/dev')
    .replace(/"cwd":"[^"]*"/g, '"cwd":"/work"')
}

async function drive(log: Log[], opts: { resume: string | null; prompt: boolean; text?: string }): Promise<void> {
  const child = spawn('hermes', ['acp'], { cwd: CWD, stdio: ['pipe', 'pipe', 'ignore'] })
  const driver = new AcpDriver(hermesDialect, 'record', { cwd: CWD, extraDirs: [], resume: opts.resume })
  const at = { n: 0 }
  const flush = () => {
    for (const frame of driver.due()) {
      log.push({ dir: 'out', at: ++at.n, frame: frame as Frame })
      driver.apply({ dir: 'out', at: at.n, frame })
      child.stdin.write(JSON.stringify(frame) + '\n')
    }
  }
  const done = new Promise<void>((resolve, reject) => {
    let buffer = ''
    let approved = false
    let prompted = false
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let newline: number
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        const frame = JSON.parse(line) as Frame
        log.push({ dir: 'in', at: ++at.n, frame })
        driver.apply({ dir: 'in', at: at.n, frame })
        flush()
        if (opts.prompt && !prompted && driver.ready()) {
          prompted = true
          const message = driver.send(opts.text ?? PROMPT)
          log.push({ dir: 'out', at: ++at.n, frame: message.wire as Frame })
          driver.apply({ dir: 'out', at: at.n, frame: message.wire })
          child.stdin.write(JSON.stringify(message.wire) + '\n')
        }
        const approvals = driver.items.list().filter((item) => item.kind === 'approval' && !(item as { resolution?: string }).resolution) as Extract<ChatItem, { kind: 'approval' }>[]
        if (approvals.length && !approved) {
          approved = true
          for (const frame of driver.respond(approvals[0]!.requestId, { decision: 'allow' })) {
            log.push({ dir: 'out', at: ++at.n, frame: frame as Frame })
            driver.apply({ dir: 'out', at: at.n, frame })
            child.stdin.write(JSON.stringify(frame) + '\n')
          }
        }
        const turns = driver.items.list().filter((item) => item.kind === 'turn') as Extract<ChatItem, { kind: 'turn' }>[]
        if (opts.prompt && turns.length) {
          setTimeout(() => resolve(), 1500)
        }
        if (!opts.prompt && driver.ready()) setTimeout(() => resolve(), 500)
      }
    })
    child.on('exit', (code) => reject(new Error(`hermes acp exited ${code}`)))
    setTimeout(() => reject(new Error('recorder timed out')), 600_000)
  })
  flush()
  await done
  child.kill()
}

describe.skipIf(!record)('record hermes fixtures', () => {
  it('records a live session, an approval, and a resume', async () => {
    mkdirSync(`${HERE}fixtures`, { recursive: true })
    const session: Log[] = []
    const only = process.env.RUN_HERMES_RECORD === 'approval'
    if (!only) {
      await drive(session, { resume: null, prompt: true })
      writeFileSync(`${HERE}fixtures/hermes-session.jsonl`, session.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    }

    const approval: Log[] = []
    await drive(approval, { resume: null, prompt: true, text: APPROVAL_PROMPT })
    writeFileSync(`${HERE}fixtures/hermes-approval.jsonl`, approval.map((entry) => JSON.stringify(entry)).join('\n') + '\n')

    if (!only) {
      const resume: Log[] = []
      await drive(resume, { resume: (session.find((entry) => entry.dir === 'in' && (entry.frame.result as { sessionId?: string } | undefined)?.sessionId)?.frame.result as { sessionId: string }).sessionId, prompt: false })
      writeFileSync(`${HERE}fixtures/hermes-resume.jsonl`, resume.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
    }

    for (const file of ['hermes-session', 'hermes-approval', 'hermes-resume']) {
      const text = readFileSync(`${HERE}fixtures/${file}.jsonl`, 'utf8')
      writeFileSync(`${HERE}fixtures/${file}.jsonl`, sanitize(text))
    }
    expect(session.length).toBeGreaterThan(5)
  }, 660_000)
})
