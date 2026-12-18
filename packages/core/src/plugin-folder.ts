import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { ActivePlugin } from './plugin-contributor'
import { packagePath } from './plugin-package'

// A folder a manifest names inside its package, one that no link leads out of.
export async function packageFolder(plugin: ActivePlugin, relative: string): Promise<string> {
  const folder = packagePath(plugin.directory, relative)
  const real = await realpath(folder).catch(() => { throw new Error('找不到这个目录') })
  if (!real.startsWith(`${await realpath(plugin.directory)}${path.sep}`) || !(await lstat(folder)).isDirectory()) throw new Error('目录不在插件包内')
  return folder
}
