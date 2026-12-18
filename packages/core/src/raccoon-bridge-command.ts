import { fileURLToPath } from 'node:url'
import type { AgentCommand } from './agent-command'

// How a stage starts the Raccoon bridge (raccoon-bridge-main.ts), as codearts-bridge-command.ts
// starts CodeArts': from source through the workspace's tsx, packaged as the raccoon-bridge.mjs
// bundled beside core.mjs, run by the Electron binary as plain Node.
export function raccoonBridgeCommand(): AgentCommand {
  if (!import.meta.url.endsWith('.ts')) {
    return { command: process.execPath, args: [fileURLToPath(new URL('./raccoon-bridge.mjs', import.meta.url))], env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  const loader = new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).href
  return { command: process.execPath, args: ['--import', loader, fileURLToPath(new URL('./raccoon-bridge-main.ts', import.meta.url))] }
}
