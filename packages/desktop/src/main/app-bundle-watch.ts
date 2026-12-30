import { statSync, watch, type FSWatcher } from 'node:fs'
import { dirname } from 'node:path'

// Electron resolves its helper through the bundle's path when a renderer launches. If the bundle
// has gone, that lookup aborts the main process. Watch the bundle entry so the old process can
// exit cleanly instead of reaching that launch.
export function watchAppBundle(executable: string, onLost: () => void): () => void {
  const bundle = dirname(dirname(dirname(executable)))
  const parent = dirname(bundle)
  const original = (() => {
    try {
      return statSync(bundle)
    } catch {
      return null
    }
  })()
  if (!original) return () => {}
  let watcher: FSWatcher | null = null
  let stopped = false

  const check = () => {
    if (stopped) return
    let lost = false
    try {
      const current = statSync(bundle)
      lost = current.dev !== original.dev || current.ino !== original.ino
    } catch {
      lost = true
    }
    if (!lost) return
    stopped = true
    watcher?.close()
    onLost()
  }

  try {
    watcher = watch(parent, check)
    watcher.on('error', check)
  } catch {
    return () => {}
  }

  return () => {
    if (stopped) return
    stopped = true
    watcher?.close()
  }
}
