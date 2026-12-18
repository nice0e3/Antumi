import { rm } from 'node:fs/promises'

// Windows refuses to remove a folder a process still holds (EBUSY), and an agent's process tree
// may let go of the one it ran in a moment after it exits: retried, then left in the temp folder
// rather than failing a job that is already done, or hiding why it failed.
export async function removeScratchDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) => {
    console.warn(`[antumi-core] left ${dir} behind:`, error instanceof Error ? error.message : String(error))
  })
}
