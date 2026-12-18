import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isSqliteBusy } from './sqlite-busy'

// Hold an OS-backed SQLite lock for the lifetime of core. This database has no user data;
// the OS releases the lock even when a process exits without cleaning up its endpoint file.
export function claimCoreHome(home: string): DatabaseSync | null {
  const lock = new DatabaseSync(join(home, 'core-lock.db'))
  try {
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
    return lock
  } catch (error) {
    lock.close()
    if (isSqliteBusy(error)) return null
    throw error
  }
}
