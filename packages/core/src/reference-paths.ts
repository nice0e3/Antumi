import path from 'node:path'

// The first of these paths that lies in one of a task's reference projects, which the agent may
// only read: an edit there is refused before anyone is asked.
export function referencePathIn(references: readonly string[], paths: readonly string[], cwd: string): string | null {
  return paths.find((file) => {
    if (!file) return false
    const resolved = path.resolve(cwd, file)
    return references.some((dir) => {
      const relative = path.relative(path.resolve(cwd, dir), resolved)
      return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    })
  }) ?? null
}
