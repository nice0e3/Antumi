import { access, constants, mkdir, realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'
import { shortTaskId } from '@antumi/protocol'
import { readJsonIfExists, writePrivateJson } from '@antumi/protocol/node'
import { Rejection } from './rejection'
import { gitTopLevel } from './workspace'

const Saved = z.object({ roots: z.array(z.string()).catch([]) }).catch({ roots: [] })

async function isDirectory(dir: string): Promise<boolean> {
  return stat(dir).then((found) => found.isDirectory(), () => false)
}

const inside = (dir: string, parent: string) => dir === parent || dir.startsWith(parent + path.sep)

// Where worktrees are laid out: the folder the user picked (ChatSettings.worktreeRoot), else the
// default under Antumi's home. Every root anything was laid out under is remembered, so what was
// made before a change is still found, listed and cleaned where it is; nothing is ever moved.
export class WorktreeRoots {
  private readonly known: string[]
  private saving: Promise<void> = Promise.resolve()

  constructor(
    readonly defaultRoot: string,
    private readonly options: { picked?: () => string | null | undefined; file?: string; home?: string } = {}
  ) {
    this.known = [defaultRoot]
  }

  // A file it cannot read leaves only the default and the current pick, rather than keeping core from starting.
  async load(): Promise<void> {
    if (!this.options.file) return
    const saved = Saved.parse(await readJsonIfExists(this.options.file).catch((error: unknown) => {
      console.error('[antumi-core] unreadable worktree roots', error)
      return undefined
    }))
    for (const root of saved.roots) if (path.isAbsolute(root) && !this.known.includes(root)) this.known.push(root)
    await this.remember(this.current())
  }

  current(): string {
    return this.options.picked?.() ?? this.defaultRoot
  }

  // Every root to look in, the default first.
  all(): string[] {
    const current = this.current()
    return this.known.includes(current) ? [...this.known] : [...this.known, current]
  }

  // Strict roots hold nothing but what Antumi laid out by id; the default has always been read as a whole.
  strict(root: string): boolean {
    return root !== this.defaultRoot
  }

  // The known root `dir` is under, by the path as given or as the root really is.
  async rootOf(dir: string): Promise<string | null> {
    const target = path.resolve(dir)
    const matches: string[] = []
    for (const root of this.all()) {
      const real = await realpath(root).catch(() => root)
      if (inside(target, root) || inside(target, real)) matches.push(root)
    }
    return matches.sort((a, b) => b.length - a.length)[0] ?? null
  }

  // The root `id`'s worktrees go under: the one its recorded worktrees are in, else one already
  // holding its folder, else the current one, so a task or conversation never ends up split across
  // two. Refused when a picked root is not there, as when its disk is not mounted: making it anew
  // would lay worktrees out where the user never meant them.
  async forId(id: string, recorded: readonly (string | null | undefined)[] = []): Promise<string> {
    let root: string | null = null
    for (const dir of recorded) {
      root = dir ? await this.rootOf(dir) : null
      if (root) break
    }
    if (!root) {
      for (const each of this.all()) {
        if (await isDirectory(path.join(each, shortTaskId(id)))) {
          root = each
          break
        }
      }
    }
    root ??= this.current()
    // The default is made as a worktree is laid out, as it always was.
    if (root !== this.defaultRoot && !(await isDirectory(root))) throw new Rejection('worktree-root-unavailable', `worktree 存放位置不可用，磁盘可能没有连接：${root}`)
    await this.remember(root)
    return root
  }

  // A folder the user picks for new worktrees, made if missing: null when it is the default.
  // Refused inside Antumi's home, where its own data is, and inside a git checkout, which would
  // show every worktree as an untracked folder.
  async check(input: string): Promise<string | null> {
    const expanded = input === '~' || /^~[\\/]/.test(input) ? path.join(os.homedir(), input.slice(1)) : input
    if (!path.isAbsolute(expanded)) throw new Rejection('worktree-root-not-absolute', input)
    const root = path.resolve(expanded)
    let existing = root
    while (!(await stat(existing).then(() => true, () => false))) {
      const parent = path.dirname(existing)
      if (parent === existing) break
      existing = parent
    }
    const real = path.join(await realpath(existing).catch(() => existing), path.relative(existing, root))
    const realDefault = await realpath(this.defaultRoot).catch(() => this.defaultRoot)
    if (root === this.defaultRoot || real === realDefault) return null
    const home = this.options.home ?? path.dirname(this.defaultRoot)
    const realHome = await realpath(home).catch(() => home)
    if (inside(root, home) || inside(real, realHome)) throw new Rejection('worktree-root-in-home', root)
    if (!(await isDirectory(existing))) throw new Rejection('worktree-root-not-directory', existing)
    const repo = await gitTopLevel(existing)
    if (repo) throw new Rejection('worktree-root-in-git', repo)
    try {
      await mkdir(root, { recursive: true })
      await access(root, constants.W_OK)
    } catch (error) {
      throw new Rejection('worktree-root-unwritable', error instanceof Error ? error.message : root)
    }
    await this.remember(root)
    return root
  }

  private async remember(root: string): Promise<void> {
    if (this.known.includes(root)) return
    this.known.push(root)
    const { file } = this.options
    if (!file) return
    const roots = [...this.known]
    this.saving = this.saving.then(() => writePrivateJson(file, { version: 1, roots })).catch((error: unknown) => console.error('[antumi-core] cannot save worktree roots', error))
    await this.saving
  }
}

export type WorktreeRootsInput = string | WorktreeRoots

// A bare folder is the one root, as before anything else could be picked.
export function worktreeRoots(input: WorktreeRootsInput): WorktreeRoots {
  return typeof input === 'string' ? new WorktreeRoots(input) : input
}
