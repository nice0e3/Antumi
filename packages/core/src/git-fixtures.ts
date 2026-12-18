import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// checkoutKey scans the filesystem itself, so Git's ceiling does not hide host repositories.
export function withoutTempAncestorGit(fs: typeof import('node:fs/promises')) {
  const outsideFixture = new Set<string>()
  let dir = realpathSync(tmpdir())
  while (path.dirname(dir) !== dir) {
    dir = path.dirname(dir)
    outsideFixture.add(path.join(dir, '.git'))
  }
  return {
    ...fs,
    stat(file: Parameters<typeof fs.stat>[0], options?: Parameters<typeof fs.stat>[1]) {
      if (typeof file === 'string' && outsideFixture.has(file)) {
        return Promise.reject(Object.assign(new Error(`No such file or directory: ${file}`), { code: 'ENOENT' }))
      }
      return fs.stat(file, options)
    }
  }
}
