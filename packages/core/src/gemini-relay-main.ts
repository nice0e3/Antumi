import { spawn } from 'node:child_process'
import { z } from 'zod'
import { GeminiAuth, GeminiProxy, ProviderHeaders } from '@antumi/protocol'
import { planLaunch } from '@antumi/protocol/node'
import { GEMINI_RELAY_ENV, startGeminiRelay } from './agents/antigravity/gemini-relay'
import { PROVIDER_KEY_ENV } from './provider-launch'

// What an Antigravity provider stage runs: a loopback Gemini compatibility relay for this stage
// alone, and agy ACP with stdio inherited directly. Daemon stops the pair together (process group
// or Windows job/tree), so core/desktop restarts never interrupt the relay or agy.

function parseArgs(argv: readonly string[]): { executable: string; agyArgs: string[] } | null {
  const sep = argv.indexOf('--')
  const own = sep >= 0 ? argv.slice(0, sep) : argv
  const agyArgs = sep >= 0 ? argv.slice(sep + 1) : []
  const at = own.indexOf('--agy')
  const executable = at >= 0 ? own[at + 1] : undefined
  return executable ? { executable, agyArgs } : null
}

function parseRecord(raw: string | undefined, schema: z.ZodType<Record<string, string>>): Record<string, string> {
  if (!raw) return {}
  try {
    return schema.parse(JSON.parse(raw))
  } catch {
    return {}
  }
}

function withLoopbackNoProxy(existing: string | undefined): string {
  const entries = (existing ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  for (const host of ['127.0.0.1', 'localhost', '::1']) {
    if (!entries.some((item) => item.toLowerCase() === host)) entries.push(host)
  }
  return entries.join(',')
}

const parsed = parseArgs(process.argv.slice(2))
const upstreamUrl = process.env[GEMINI_RELAY_ENV.upstreamUrl]?.trim()
const apiKey = process.env[PROVIDER_KEY_ENV]?.trim()
if (!parsed || !upstreamUrl || !apiKey) {
  process.stderr.write('usage: gemini-relay --agy <executable> -- <agy args...>\n')
  process.exit(2)
}

const auth = GeminiAuth.catch('api_key').parse(process.env[GEMINI_RELAY_ENV.auth])
const proxy = GeminiProxy.catch('follow').parse(process.env[GEMINI_RELAY_ENV.proxy])
const headers = parseRecord(process.env[GEMINI_RELAY_ENV.headers], ProviderHeaders)
const modelPaths = parseRecord(process.env[GEMINI_RELAY_ENV.modelPaths], z.record(z.string(), z.string()))

const relay = await startGeminiRelay({ upstreamUrl, apiKey, auth, proxy, headers, modelPaths })

// Build agy's env without the real upstream API key or relay-internal settings.
const childEnv: NodeJS.ProcessEnv = { ...process.env }
delete childEnv.ELECTRON_RUN_AS_NODE
delete childEnv[PROVIDER_KEY_ENV]
for (const name of Object.values(GEMINI_RELAY_ENV)) delete childEnv[name]
childEnv.GEMINI_API_KEY = relay.token
childEnv.GOOGLE_GEMINI_BASE_URL = relay.url
const noProxy = withLoopbackNoProxy(childEnv.NO_PROXY ?? childEnv.no_proxy)
childEnv.NO_PROXY = noProxy
if (process.platform !== 'win32') childEnv.no_proxy = noProxy

const launch = planLaunch(parsed.executable, parsed.agyArgs, process.cwd(), childEnv)
const child = spawn(launch.file, launch.args, { cwd: process.cwd(), env: launch.env, stdio: 'inherit', windowsHide: true })

let stopping = false
const finish = (code: number) => {
  if (stopping) return
  stopping = true
  void relay.close().finally(() => process.exit(code))
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(signal, () => {
    child.kill(signal)
    const force = setTimeout(() => child.kill('SIGKILL'), 3000)
    force.unref()
  })
}

child.once('error', (error) => {
  process.stderr.write(`gemini-relay: 启动 ${parsed.executable} 失败：${error.message}\n`)
  finish(1)
})
child.once('exit', (code, signal) => {
  finish(code ?? (signal ? 1 : 0))
})
