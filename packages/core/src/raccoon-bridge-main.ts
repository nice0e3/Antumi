import { spawn } from 'node:child_process'
import { readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { RaccoonBridge } from './agents/raccoon/raccoon-bridge'
import { cachedCatalog, raccoonFiles } from './agents/raccoon/raccoon-home'
import { raccoonProfile } from './agents/raccoon/raccoon-models'

// What an agent stage runs for SenseTime Raccoon: box-agent-acp in Antumi's own box-agent home, and
// the bridge (agents/raccoon/raccoon-bridge.ts) between it and the ACP Antumi speaks on stdio. The
// daemon stops the two together (the process group, or the tree on Windows).

const at = process.argv.indexOf('--box-agent')
const executable = at >= 0 ? process.argv[at + 1] : undefined
const home = process.env.BOX_AGENT_HOME
if (!executable || !home) {
  process.stderr.write('usage: BOX_AGENT_HOME=<dir> raccoon-bridge --box-agent <executable>\n')
  process.exit(2)
}

const Start = z.object({ mode: z.string().optional(), model: z.string().optional(), effort: z.string().optional() })
const start = (() => { try { return Start.safeParse(JSON.parse(process.env.ANTUMI_RACCOON_START ?? '{}')).data ?? {} } catch { return {} } })()
const files = raccoonFiles(home)
const models = await cachedCatalog(home)
const revision = models.length ? raccoonProfile(models, files.auth).revision : null

// box-agent reads its MCP servers once, as it starts, and only from a file in its home: each
// process gets one of its own, named for it, so concurrent conversations never read another's.
const config = path.dirname(files.config)
const mcpFile = path.join(config, `mcp-${process.pid}.json`)
async function sweepMcpFiles(): Promise<void> {
  for (const name of await readdir(config).catch(() => [])) {
    const pid = /^mcp-(\d+)\.json$/.exec(name)?.[1]
    if (!pid || Number(pid) === process.pid) continue
    try {
      process.kill(Number(pid), 0)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') await rm(path.join(config, name), { force: true })
    }
  }
}
await sweepMcpFiles()
await writeFile(mcpFile, process.env.ANTUMI_RACCOON_MCP ?? '{"mcpServers":{}}', { mode: 0o600 })

const env: NodeJS.ProcessEnv = { ...process.env, BOX_AGENT_HOME: home, BOX_AGENT_MCP_CONFIG_PATH: mcpFile }
delete env.ELECTRON_RUN_AS_NODE
delete env.ANTUMI_RACCOON_START
delete env.ANTUMI_RACCOON_MCP

const agent = spawn(executable, [], { cwd: process.cwd(), env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
let stopping = false

const write = (stream: NodeJS.WritableStream) => (frame: unknown) => { stream.write(`${JSON.stringify(frame)}\n`) }
const bridge = new RaccoonBridge(models, revision, start, write(agent.stdin), write(process.stdout))

const removeMcpFile = () => rm(mcpFile, { force: true }).catch(() => {})

function stop(code: number): void {
  if (stopping) return
  stopping = true
  agent.stdin.end()
  agent.kill('SIGTERM')
  const force = setTimeout(() => agent.kill('SIGKILL'), 3000)
  force.unref()
  agent.once('exit', () => { void removeMcpFile().then(() => process.exit(code)) })
  if (agent.exitCode !== null || agent.signalCode !== null) void removeMcpFile().then(() => process.exit(code))
}

agent.once('error', (error) => {
  process.stderr.write(`商汤小浣熊未能启动：${error.message}\n`)
  void removeMcpFile().then(() => process.exit(1))
})
agent.once('exit', (code) => {
  if (stopping) return
  stopping = true
  // The process ending is what the driver reads; a second lets an answer it is owed go first.
  setTimeout(() => { void removeMcpFile().then(() => process.exit(code ?? 1)) }, 1000)
})

const parse = (line: string): unknown => { try { return JSON.parse(line) } catch { return undefined } }

createInterface({ input: agent.stdout }).on('line', (line) => {
  if (!line.trim()) return
  const frame = parse(line)
  if (frame === undefined) process.stdout.write(`${line}\n`)
  else bridge.fromAgent(frame)
})

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (!line.trim()) return
  const frame = parse(line)
  if (frame === undefined) agent.stdin.write(`${line}\n`)
  else bridge.fromClient(frame)
})
lines.on('close', () => stop(0))
process.on('SIGTERM', () => stop(0))
process.on('SIGINT', () => stop(0))
