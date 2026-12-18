import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRIDGE_DEFAULT_PORT } from './bridge-protocol'
import { BridgeServer } from './bridge-server'
import { BridgeAdmission, readBridgeState, writeBridgeFile } from './bridge-admission'
import { bridgeInstallScript } from './bridge-install'
import { BRIDGE_USAGE, bridgeAdminHandler, defaultAdminPath, parseBridgeArgs, runBridgeCli, serveBridgeAdmin } from './bridge-admin'

// The bridge as a program of its own, on the user's server: node bridge-server.mjs --port 7830
// --data /var/lib/antumi-bridge. The install script (bridge-install.ts) runs it under systemd. With
// a command first (`bridge-server.mjs list`) it is instead the command line for the bridge running
// there, over its admin socket.

const args = parseBridgeArgs(process.argv.slice(2))
const flag = (name: string) => (typeof args.flags[name] === 'string' ? String(args.flags[name]) : undefined)
const data = flag('data') ?? process.env.STATE_DIRECTORY ?? path.resolve('antumi-bridge-data')
const adminPath = flag('admin') ?? defaultAdminPath(data)

if (args.flags.help || args.positionals[0] === 'help') {
  console.log(BRIDGE_USAGE)
} else if (args.positionals.length) {
  void runBridgeCli(args, adminPath).then((code) => process.exit(code))
} else {
  serve()
}

// This file, bundled, is the whole bridge: the script carries a copy of it.
function installScript(): (() => string) | undefined {
  const self = fileURLToPath(import.meta.url)
  return self.endsWith('.mjs') ? () => bridgeInstallScript(readFileSync(self)) : undefined
}

function serve(): void {
  const port = Number(flag('port') ?? BRIDGE_DEFAULT_PORT)
  mkdirSync(data, { recursive: true })
  const admission = new BridgeAdmission({ ...readBridgeState(data), persist: (file, next) => writeBridgeFile(data, file, next) })
  // Forgotten computers leave the file now rather than at the next change.
  admission.save('computers')
  const server = new BridgeServer({ port, admission })
  const started = server.start().then(async (listening) => {
    console.log(`[antumi-bridge] listening on ${listening}, ${admission.mode} mode`)
    const admin = await serveBridgeAdmin(adminPath, bridgeAdminHandler(server, installScript()), flag('admin-group'))
    console.log(`[antumi-bridge] admin socket at ${adminPath}`)
    return admin
  }, (error: unknown) => {
    console.error('[antumi-bridge] could not start:', error)
    process.exit(1)
  })
  // Without its admin socket the bridge still carries phones; it says why it has none.
  started.catch((error: unknown) => console.error('[antumi-bridge] no admin socket:', error instanceof Error ? error.message : error))
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      void started.then((admin) => admin.close(), () => undefined).then(() => server.stop()).finally(() => process.exit(0))
    })
  }
}
