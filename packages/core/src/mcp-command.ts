import { fileURLToPath } from 'node:url'
import type { McpServer } from './agent-command'

// Every open conversation starts its own MCP process, so Node's default thread pools multiply
// with the chats; a stdio relay needs one V8 worker, two libuv workers (the --run launcher also
// proxies HTTP MCP servers) and no inspector thread.
const NODE_THREAD_ARGS = ['--v8-pool-size=1', '--disable-sigusr1']
const NODE_THREAD_ENV = { UV_THREADPOOL_SIZE: '2' }

// How an agent starts Antumi's MCP server (mcp-main.ts). From source it goes through the
// workspace's tsx; packaged, the launcher names the bundled mcp.mjs, run by the Electron binary as
// plain Node. The server's env states the flag outright because an agent's environment lacks it,
// and an env wrapper (/usr/bin/env) is not there on Windows.
export function mcpCommand(...args: string[]): McpServer {
  // An installed app's agent can pass its bundle path into a source checkout it starts.
  const bundled = import.meta.url.endsWith('.ts') ? undefined : process.env.ANTUMI_MCP_JS
  if (bundled) {
    return { command: process.execPath, args: [...NODE_THREAD_ARGS, bundled, ...args], env: { ELECTRON_RUN_AS_NODE: '1', ...NODE_THREAD_ENV } }
  }
  const loader = new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).href
  const entry = fileURLToPath(new URL('./mcp-main.ts', import.meta.url))
  return { command: process.execPath, args: [...NODE_THREAD_ARGS, '--import', loader, entry, ...args], env: { ...NODE_THREAD_ENV } }
}
