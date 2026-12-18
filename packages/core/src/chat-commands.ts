import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { MAX_CHAT_COMMANDS, MAX_PINNED_CHAT_COMMANDS, SavedChatCommand } from '@antumi/protocol'
import { Rejection } from './rejection'

const PLUGIN_OWNED = '这条命令来自插件，不能修改或删除；停用或卸载插件时它会一起移除'

type Fields = Pick<SavedChatCommand, 'name' | 'description' | 'prompt' | 'projectPath'>

const SELECT = `SELECT id, name, description, prompt, project_path AS projectPath, created_at AS createdAt, pinned_at AS pinnedAt, plugin_id AS pluginId, run
  FROM chat_commands ORDER BY created_at, rowid`

// A command that runs a plugin command keeps a prompt a client from before run would insert: its description.
const promptOf = (command: { name: string; description: string; prompt?: string }) => command.prompt ?? (command.description || `/${command.name}`)

// Rows live in `chat_commands`, which TaskStore's migrations create.
export class ChatCommandStore {
  private readonly db: DatabaseSync

  constructor(
    file: string,
    private readonly emit: (commands: SavedChatCommand[]) => void,
    private readonly now: () => number = Date.now
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  close(): void {
    this.db.close()
  }

  list(): SavedChatCommand[] {
    return this.db.prepare(SELECT).all().map((row) => SavedChatCommand.parse(row.run === null ? { ...row, run: undefined } : row))
  }

  // createWithId: an import keeps the id it came with; one that is not here yet is created under
  // it. A normal edit names an id that must still be there.
  save(fields: Fields & { id?: string }, options: { createWithId?: boolean } = {}): SavedChatCommand {
    const { id, name, description, prompt, projectPath } = fields
    if (id && this.list().some((each) => each.id === id && each.pluginId)) throw new Rejection('chat_command_from_plugin', PLUGIN_OWNED)
    if (this.taken(name, projectPath, id)) {
      throw new Rejection('chat_command_taken', projectPath ? `这个项目已经有 /${name} 了` : `已经有 /${name} 了`)
    }
    if (id) {
      const changed = this.db
        .prepare('UPDATE chat_commands SET name = ?, description = ?, prompt = ?, project_path = ? WHERE id = ?')
        .run(name, description, prompt, projectPath, id).changes
      if (changed === 0) {
        if (!options.createWithId) throw new Rejection('chat_command_not_found', '这条命令已经被删除了')
        if (this.count() >= MAX_CHAT_COMMANDS) throw new Rejection('chat_commands_full', `最多保存 ${MAX_CHAT_COMMANDS} 条命令`)
        this.db
          .prepare('INSERT INTO chat_commands (id, name, description, prompt, project_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, name, description, prompt, projectPath, this.now())
      }
      this.changed()
      return this.get(id)
    }
    if (this.count() >= MAX_CHAT_COMMANDS) throw new Rejection('chat_commands_full', `最多保存 ${MAX_CHAT_COMMANDS} 条命令`)
    const created = randomUUID()
    this.db
      .prepare('INSERT INTO chat_commands (id, name, description, prompt, project_path, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(created, name, description, prompt, projectPath, this.now())
    this.changed()
    return this.get(created)
  }

  // Pinning one already pinned keeps its place among the others. The limit counts every pinned
  // command, whichever conversations it shows in, so the user has one number to keep in mind.
  pin(id: string, pinned: boolean): SavedChatCommand {
    const command = this.get(id)
    if (pinned === (command.pinnedAt != null)) return command
    if (pinned && this.list().filter((each) => each.pinnedAt != null).length >= MAX_PINNED_CHAT_COMMANDS) {
      throw new Rejection('chat_command_pins_full', `最多固定 ${MAX_PINNED_CHAT_COMMANDS} 条命令，先取消一条`)
    }
    this.db.prepare('UPDATE chat_commands SET pinned_at = ? WHERE id = ?').run(pinned ? this.now() : null, id)
    this.changed()
    return this.get(id)
  }

  // Deleting one that is already gone is not an error: another window got there first.
  delete(id: string): void {
    if (this.list().some((each) => each.id === id && each.pluginId)) throw new Rejection('chat_command_from_plugin', PLUGIN_OWNED)
    if (this.db.prepare('DELETE FROM chat_commands WHERE id = ?').run(id).changes > 0) this.changed()
  }

  // Makes the plugin's commands exactly `commands`, for every conversation. A command already taken
  // under its name keeps its id and its pin; one the user or another plugin holds under that name is
  // left alone and returned with why. Nothing is written when nothing differs.
  applyPlugin(pluginId: string, commands: readonly (Pick<SavedChatCommand, 'name' | 'description'> & { prompt?: string; run?: string })[]): { name: string; reason: string }[] {
    const all = this.list()
    const mine = all.filter((each) => each.pluginId === pluginId)
    const names = new Set(commands.map((command) => command.name.toLowerCase()))
    const drop = mine.filter((each) => !names.has(each.name.toLowerCase()))
    const skipped: { name: string; reason: string }[] = []
    const update: { id: string; command: (typeof commands)[number] }[] = []
    const insert: (typeof commands)[number][] = []
    let count = all.length - drop.length
    const remembered = new Map(this.db.prepare('SELECT name, pinned_at AS pinnedAt FROM plugin_command_pins WHERE plugin_id = ?').all(pluginId).map((row) => [String(row.name), Number(row.pinnedAt)]))
    let pinned = all.filter((each) => each.pinnedAt != null).length
    const pins = new Map<string, number>()
    for (const command of commands) {
      const lower = command.name.toLowerCase()
      const own = mine.find((each) => each.name.toLowerCase() === lower)
      if (own) {
        if (own.name !== command.name || own.description !== command.description || own.prompt !== promptOf(command) || (own.run ?? null) !== (command.run ?? null)) update.push({ id: own.id, command })
        continue
      }
      const holder = all.find((each) => each.projectPath === null && each.name.toLowerCase() === lower)
      if (holder) skipped.push({ name: command.name, reason: holder.pluginId ? `插件 ${holder.pluginId} 已经有 /${command.name} 了` : `你已经有 /${command.name} 了，没有覆盖` })
      else if (count >= MAX_CHAT_COMMANDS) skipped.push({ name: command.name, reason: `命令已满（最多 ${MAX_CHAT_COMMANDS} 条）` })
      else {
        insert.push(command); count++
        // The pin it had before the plugin was turned off, if there is still room for it.
        const pin = remembered.get(lower)
        if (pin !== undefined && pinned < MAX_PINNED_CHAT_COMMANDS) { pins.set(lower, pin); pinned++ }
      }
    }
    // What was remembered is now in the rows (or no longer wanted): nothing is kept twice.
    if (remembered.size > 0) this.db.prepare('DELETE FROM plugin_command_pins WHERE plugin_id = ?').run(pluginId)
    if (drop.length + update.length + insert.length === 0) return skipped
    this.db.exec('BEGIN')
    try {
      for (const each of drop) this.db.prepare('DELETE FROM chat_commands WHERE id = ?').run(each.id)
      for (const { id, command } of update) this.db.prepare('UPDATE chat_commands SET name = ?, description = ?, prompt = ?, run = ? WHERE id = ?').run(command.name, command.description, promptOf(command), command.run ?? null, id)
      for (const command of insert) {
        this.db
          .prepare('INSERT INTO chat_commands (id, name, description, prompt, project_path, created_at, plugin_id, pinned_at, run) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)')
          .run(randomUUID(), command.name, command.description, promptOf(command), this.now(), pluginId, pins.get(command.name.toLowerCase()) ?? null, command.run ?? null)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.changed()
    return skipped
  }

  // The plugin is turned off: its commands go, and the pins on them wait in their own table for
  // applyPlugin, so turning it on again does not lose them.
  suspendPlugin(pluginId: string): void {
    const mine = this.list().filter((each) => each.pluginId === pluginId)
    if (mine.length === 0) return
    for (const each of mine) {
      if (each.pinnedAt != null) this.db.prepare('INSERT OR REPLACE INTO plugin_command_pins (plugin_id, name, pinned_at) VALUES (?, ?, ?)').run(pluginId, each.name.toLowerCase(), each.pinnedAt)
      this.db.prepare('DELETE FROM chat_commands WHERE id = ?').run(each.id)
    }
    this.changed()
  }

  // Suspends the commands of a plugin that is off and drops those of one not installed, with its pins.
  retainPlugins(installed: ReadonlySet<string>, enabled: ReadonlySet<string>): void {
    for (const id of new Set(this.list().flatMap((each) => each.pluginId && !enabled.has(each.pluginId) ? [each.pluginId] : []))) {
      if (installed.has(id)) this.suspendPlugin(id)
      else this.applyPlugin(id, [])
    }
    for (const row of this.db.prepare('SELECT DISTINCT plugin_id AS pluginId FROM plugin_command_pins').all()) {
      if (!installed.has(String(row.pluginId))) this.db.prepare('DELETE FROM plugin_command_pins WHERE plugin_id = ?').run(String(row.pluginId))
    }
  }

  // Checked here rather than left to the unique index, to say which name clashed.
  private taken(name: string, projectPath: string | null, id: string | undefined): boolean {
    const lower = name.toLowerCase()
    return this.list().some((each) => each.id !== id && each.name.toLowerCase() === lower && each.projectPath === projectPath)
  }

  private get(id: string): SavedChatCommand {
    const command = this.list().find((each) => each.id === id)
    if (!command) throw new Rejection('chat_command_not_found', '这条命令已经被删除了')
    return command
  }

  private count(): number {
    return z.object({ count: z.number() }).parse(this.db.prepare('SELECT count(*) AS count FROM chat_commands').get()).count
  }

  private changed(): void {
    this.emit(this.list())
  }
}
