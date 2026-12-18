import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveHostOptions } from './host-options'
import { startHost } from './start-host'

async function main(): Promise<void> {
  const backendDir = path.dirname(fileURLToPath(import.meta.url))
  const options = await resolveHostOptions(process.env, backendDir)
  const host = await startHost(options)
  if (host === null) {
    // A previous start holds the home; it keeps serving, so this one simply does not fight it.
    console.info('[antumi] another host is starting; stepping aside')
    return
  }
  console.info(`[antumi] host listening at ${host.url}`)
  const shutdown = (): void => {
    void host.close().finally(() => process.exit(0))
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error) => {
    console.error(`[antumi] host failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
}
