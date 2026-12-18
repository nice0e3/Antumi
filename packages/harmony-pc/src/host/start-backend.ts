import { join } from 'node:path'
import type { CoreEndpoint } from '@antumi/protocol'
import { backendToStart, runningCore } from '@antumi/protocol/node'

export type BackendName = 'daemon' | 'core'
export type Launch = (name: BackendName) => void

const DEFAULT_TIMEOUT_MS = 30_000
const POLL_MS = 200

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// The environment a backend expects; the caller's PATH and HOME are left as given.
export function backendEnv(home: string, backendDir: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    ANTUMI_HOME: home,
    ANTUMI_MCP_JS: join(backendDir, 'mcp.mjs'),
    ANTUMI_PTY_BINDING: join(backendDir, 'pty.node')
  }
}

// Starts whichever backends are missing, then waits for core to publish and accept its port.
export async function startBackend(options: {
  version: string
  home: string
  launch: Launch
  timeoutMs?: number
}): Promise<CoreEndpoint> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const plan = await backendToStart(options.version, options.home)
  for (const name of plan) options.launch(name)

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const core = await runningCore(options.home)
    if (core !== null) return core
    await sleep(POLL_MS)
  }
  throw new Error(`core did not answer within ${timeoutMs}ms`)
}
