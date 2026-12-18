import { realpath } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { ProjectChoice } from '@antumi/protocol'
import { describeProjects } from './project-choices'
import { normalizeRepoPath } from './workspace'

const RECENT_LIMIT = 50

// The projects tasks and conversations have used, most recent first, offered again when
// picking one. Rows live in known_repos, which TaskStore's migrations create and seed.
// A worktree is never one of them: it belongs to its repository, which is offered in its place.
export class ProjectRegistry {
  private readonly db: DatabaseSync

  constructor(
    file: string,
    private readonly now: () => number = Date.now
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  close(): void {
    this.db.close()
  }

  recent(): string[] {
    return this.db
      .prepare('SELECT path FROM known_repos ORDER BY used_at DESC LIMIT ?')
      .all(RECENT_LIMIT)
      .map((row) => z.object({ path: z.string() }).parse(row).path)
  }

  // Cached identities only: opening a picker never needs to inspect a checkout.
  suggestions(): { paths: string[]; choices: ProjectChoice[] } {
    const paths = this.recent()
    const choices = this.db.prepare(`SELECT c.data FROM known_repos r
      JOIN project_choices c ON c.path = r.path
      WHERE r.path IN (SELECT path FROM known_repos ORDER BY used_at DESC LIMIT ?)
      ORDER BY r.used_at DESC`).all(RECENT_LIMIT).map((row) => ProjectChoice.parse(JSON.parse(String(row.data))))
    return { paths, choices }
  }

  rememberChoices(choices: readonly ProjectChoice[]): void {
    const write = this.db.prepare('INSERT INTO project_choices (path, data) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET data = excluded.data')
    for (const choice of choices) write.run(normalizeRepoPath(choice.path), JSON.stringify(choice))
  }

  remember(paths: readonly string[]): void {
    if (paths.length === 0) return
    const upsert = this.db.prepare(
      'INSERT INTO known_repos (path, used_at) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET used_at = excluded.used_at'
    )
    const at = this.now()
    this.db.exec('BEGIN')
    try {
      paths.forEach((projectPath) => upsert.run(normalizeRepoPath(projectPath), at))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    // In the background: nothing that remembers a project waits for git. A closed registry ends it.
    void this.settle(paths.map(normalizeRepoPath)).catch(() => {})
  }

  // Gives each worktree's place to the repository it belongs to, at the time the worktree was last
  // used. A path already known as a project of its own is not inspected again; one that cannot be
  // inspected and was never known as a worktree is left alone.
  async settle(paths: readonly string[] = this.recent()): Promise<void> {
    const cached = this.suggestions().choices
    const settled = new Set(cached.filter((choice) => !choice.worktree).map((choice) => choice.path))
    const unknown = paths.filter((projectPath) => !settled.has(projectPath))
    if (unknown.length === 0) return
    const inspected: ProjectChoice[] = []
    const described = await describeProjects(unknown, (choice) => inspected.push(choice), cached)
    this.rememberChoices(inspected)
    const copies = described.filter((choice) => choice.worktree)
    if (copies.length === 0) return
    // Git names the repository by its real path; the user may have picked it through a link.
    const listed = new Map<string, string>()
    for (const projectPath of this.recent()) listed.set(await realpath(projectPath).catch(() => projectPath), projectPath)
    for (const choice of copies) this.replace(choice.path, choice.source && (listed.get(choice.source) ?? choice.source))
  }

  private replace(projectPath: string, source: string | null): void {
    this.db.exec('BEGIN')
    try {
      const row = this.db.prepare('DELETE FROM known_repos WHERE path = ? RETURNING used_at').get(projectPath)
      if (row && source) {
        this.db.prepare('INSERT INTO known_repos (path, used_at) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET used_at = max(used_at, excluded.used_at)')
          .run(normalizeRepoPath(source), Number(row.used_at))
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  // Only stops offering it: tasks and conversations that use it keep it.
  forget(projectPath: string): void {
    this.db.prepare('DELETE FROM known_repos WHERE path = ?').run(normalizeRepoPath(projectPath))
  }
}
