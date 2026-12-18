import { useEffect, useState } from 'react'
import { t } from './i18n'
import { useCore, useStartBranchSupported } from './core-store'

// Why work that needs git cannot be done on some projects.
export type GitShortfall = 'git-missing' | 'not-git'

// Missing git is said first: with none, core reads every project as not a git repo.
export function gitShortfall(paths: readonly string[], gitMissing: boolean, nonGit: ReadonlySet<string>): GitShortfall | null {
  if (paths.length === 0) return null
  if (gitMissing) return 'git-missing'
  return paths.some((path) => nonGit.has(path)) ? 'not-git' : null
}

// A task's projects as core takes them: a sole one that is not git runs in place, while several
// must each be git (this dialog offers no reference projects, which core would exempt).
export function taskGitCheck(paths: readonly string[], gitMissing: boolean, nonGit: ReadonlySet<string>): { shortfall: GitShortfall; blocks: boolean } | null {
  const shortfall = gitShortfall(paths, gitMissing, nonGit)
  return shortfall ? { shortfall, blocks: paths.length > 1 } : null
}

export function useGitMissing(): boolean {
  return useCore((s) => s.environment?.checks.find((check) => check.tool === 'git')?.status === 'missing')
}

// Which of the projects are not git repos, by what core says of each; one it has not answered
// for yet counts as git, so a choice does not flicker away while it is asked. A core without
// projects.branches cannot say, and none count.
export function useNonGitProjects(projects: readonly string[]): ReadonlySet<string> {
  const rpc = useCore((s) => s.rpc)
  const supported = useStartBranchSupported()
  const [known, setKnown] = useState<Record<string, boolean>>({})
  const asked = supported ? projects : []
  const key = asked.join('\n')
  useEffect(() => {
    if (!rpc) return
    let live = true
    for (const path of asked) {
      void rpc.call('projects.branches', { path }).then((next) => {
        if (live) setKnown((current) => ({ ...current, [path]: next.git }))
      }, () => {})
    }
    return () => { live = false }
  }, [rpc, key])
  return new Set(asked.filter((path) => known[path] === false))
}

export function useGitShortfall(paths: readonly string[]): { shortfall: GitShortfall | null; gitMissing: boolean; nonGit: ReadonlySet<string> } {
  const gitMissing = useGitMissing()
  const nonGit = useNonGitProjects(paths)
  return { shortfall: gitShortfall(paths, gitMissing, nonGit), gitMissing, nonGit }
}

// Why a worktree cannot be offered.
export function worktreeBlockerText(shortfall: GitShortfall): string {
  return shortfall === 'git-missing' ? t('gitRequirement.gitNotFound') : t('labels.eachProjectMustBeAGitRepositoryTo')
}
