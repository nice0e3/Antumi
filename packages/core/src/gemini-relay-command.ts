import { fileURLToPath } from 'node:url'
import type { AgentCommand } from './agent-command'

// How a stage starts the Gemini relay (gemini-relay-main.ts), as codearts-bridge-command starts
// CodeArts' bridge: from source through the workspace's tsx, packaged as gemini-relay.mjs bundled
// beside core.mjs and run by the Electron binary as plain Node.
export function geminiRelayCommand(): AgentCommand {
  if (!import.meta.url.endsWith('.ts')) {
    return { command: process.execPath, args: [fileURLToPath(new URL('./gemini-relay.mjs', import.meta.url))], env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  const loader = new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).href
  return { command: process.execPath, args: ['--import', loader, fileURLToPath(new URL('./gemini-relay-main.ts', import.meta.url))] }
}
