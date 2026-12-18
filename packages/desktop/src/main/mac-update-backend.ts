import type { BackendStop } from '@antumi/protocol/node'
import { InstallBlocked } from './app-update'

export type MacUpdateBackend = {
  stop: () => Promise<BackendStop>
  restore: () => Promise<void>
  replaceBundle: () => Promise<unknown>
}

// A renamed running bundle retains its old privacy identity, even after it goes to Trash.
// Keep that bundle in place until every local backend process has exited.
export async function replaceMacBundle(backend: MacUpdateBackend): Promise<void> {
  const stopped = await backend.stop()
  if (!stopped.stopped) {
    if (stopped.blockers) throw new InstallBlocked(stopped.blockers)
    await restore(backend)
    throw new Error(stopped.process === 'core' ? 'core-unresponsive' : 'daemon-unresponsive')
  }
  try {
    await backend.replaceBundle()
  } catch (error) {
    await restore(backend)
    throw error
  }
}

async function restore(backend: MacUpdateBackend): Promise<void> {
  await backend.restore().catch((error: unknown) => console.error('[antumi] backend recovery after failed update', error))
}
