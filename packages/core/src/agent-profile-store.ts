import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { AgentCall, AgentGroup, AgentProfile, AgentProfileFields, sortAgentGroups } from '@antumi/protocol'
import { Rejection } from './rejection'

export class AgentProfileStore {
  private readonly db: DatabaseSync
  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }
  close(): void { this.db.close() }
  list(): AgentProfile[] {
    return this.db.prepare('SELECT data FROM agent_profiles ORDER BY rowid DESC').all().map((row) => AgentProfile.parse(JSON.parse(String(row.data))))
  }
  find(id: string): AgentProfile | null {
    const row = this.db.prepare('SELECT data FROM agent_profiles WHERE id = ?').get(id)
    return row ? AgentProfile.parse(JSON.parse(String(row.data))) : null
  }
  get(id: string): AgentProfile {
    const profile = this.find(id)
    if (!profile) throw new Rejection('profile-not-found', '智能体不存在')
    return profile
  }
  // groupId: where a new profile goes. Fields hold no group, so saving one keeps whatever it is in.
  // createWithId: the id is the one the caller wants for a profile nothing was saved under.
  save(fields: AgentProfileFields, id?: string, groupId: string | null = null, options: { createWithId?: boolean } = {}): AgentProfile {
    const at = this.now()
    const base = id
      ? (options.createWithId ? this.find(id) : null) ?? (options.createWithId ? { id, archivedAt: null, createdAt: at, groupId } : this.get(id))
      : { id: randomUUID(), archivedAt: null, createdAt: at, groupId }
    const profile = AgentProfile.parse({ ...base, ...AgentProfileFields.parse(fields), updatedAt: at })
    this.write(profile)
    return profile
  }
  // Its home conversation is core's to name, apart from what the user edits.
  setHome(id: string, conversationId: string | null): AgentProfile {
    const profile = AgentProfile.parse({ ...this.get(id), homeConversationId: conversationId })
    this.db.prepare('UPDATE agent_profiles SET data = ? WHERE id = ?').run(JSON.stringify(profile), id)
    return profile
  }
  // Each of ids into the group, or out of any; those already there are left as they are.
  setGroup(ids: readonly string[], groupId: string | null): AgentProfile[] {
    const profiles = [...new Set(ids)].map((id) => this.get(id))
    const moved = profiles.filter((profile) => (profile.groupId ?? null) !== groupId).map((profile) => ({ ...profile, groupId, updatedAt: this.now() }))
    this.transaction(() => moved.forEach((profile) => this.write(profile)))
    return moved
  }
  groups(): AgentGroup[] {
    return sortAgentGroups(this.db.prepare('SELECT data FROM agent_groups').all().map((row) => AgentGroup.parse(JSON.parse(String(row.data)))))
  }
  group(id: string): AgentGroup {
    const row = this.db.prepare('SELECT data FROM agent_groups WHERE id = ?').get(id)
    if (!row) throw new Rejection('agent-group-not-found', '分组不存在')
    return AgentGroup.parse(JSON.parse(String(row.data)))
  }
  saveGroup(name: string, id?: string): AgentGroup {
    const at = this.now()
    const group = AgentGroup.parse({ ...(id ? this.group(id) : { id: randomUUID(), createdAt: at }), name, updatedAt: at })
    this.db.prepare('INSERT INTO agent_groups(id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(group.id, JSON.stringify(group))
    return group
  }
  // Removes the group and takes its profiles out of it, at once; returns the profiles changed.
  deleteGroup(id: string): AgentProfile[] {
    this.group(id)
    const members = this.list().filter((profile) => profile.groupId === id).map((profile) => ({ ...profile, groupId: null, updatedAt: this.now() }))
    this.transaction(() => {
      this.db.prepare('DELETE FROM agent_groups WHERE id = ?').run(id)
      members.forEach((profile) => this.write(profile))
    })
    return members
  }
  private write(profile: AgentProfile): void {
    this.db.prepare('INSERT INTO agent_profiles(id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(profile.id, JSON.stringify(profile))
  }
  private transaction(run: () => void): void {
    this.db.exec('BEGIN')
    try { run(); this.db.exec('COMMIT') } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  archive(id: string, archived: boolean): AgentProfile {
    const profile = { ...this.get(id), archivedAt: archived ? this.now() : null, updatedAt: this.now() }
    this.write(profile)
    return profile
  }
  delete(id: string): AgentProfile[] {
    const changed = this.list().flatMap((profile) => profile.id !== id && profile.callableProfiles.includes(id)
      ? [{ ...profile, callableProfiles: profile.callableProfiles.filter((target) => target !== id), updatedAt: this.now() }]
      : [])
    this.transaction(() => {
      this.db.prepare('DELETE FROM agent_profiles WHERE id = ?').run(id)
      this.db.prepare('DELETE FROM agent_memories WHERE profile_id = ?').run(id)
      this.db.prepare('DELETE FROM agent_memory_settings WHERE profile_id = ?').run(id)
      this.db.prepare('DELETE FROM agent_memory_dismissed WHERE profile_id = ?').run(id)
      this.db.prepare(`DELETE FROM agent_memory_notes WHERE conversation_id IN (
        SELECT id FROM conversations WHERE json_extract(agent_profile, '$.id') = ?
      )`).run(id)
      changed.forEach((profile) => this.write(profile))
    })
    return changed
  }
  calls(parentId?: string): AgentCall[] {
    const rows = parentId ? this.db.prepare('SELECT data FROM agent_calls WHERE parent_id = ? ORDER BY rowid').all(parentId)
      : this.db.prepare('SELECT data FROM agent_calls ORDER BY rowid').all()
    return rows.map((row) => AgentCall.parse(JSON.parse(String(row.data))))
  }
  // Callers with a call still open or a result not yet delivered, in the order they first called:
  // what scheduling walks, read without parsing finished history.
  pendingParents(): string[] {
    const rows = this.db.prepare(
      `SELECT parent_id FROM agent_calls WHERE json_extract(data, '$.state') IN ('queued', 'starting', 'running', 'awaiting')
        OR json_extract(data, '$.delivered') = 0 GROUP BY parent_id ORDER BY MIN(rowid)`
    ).all()
    return rows.map((row) => String(row.parent_id))
  }
  underwayCalls(): AgentCall[] {
    const rows = this.db.prepare(
      `SELECT data FROM agent_calls WHERE json_extract(data, '$.state') IN ('starting', 'running', 'awaiting') ORDER BY rowid`
    ).all()
    return rows.map((row) => AgentCall.parse(JSON.parse(String(row.data))))
  }
  call(id: string): AgentCall {
    const row = this.db.prepare('SELECT data FROM agent_calls WHERE id = ?').get(id)
    if (!row) throw new Rejection('agent-call-not-found', '委派记录不存在')
    return AgentCall.parse(JSON.parse(String(row.data)))
  }
  saveCall(call: AgentCall): AgentCall {
    const parsed = AgentCall.parse({ ...call, updatedAt: this.now() })
    this.db.prepare('INSERT INTO agent_calls(id, parent_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(parsed.id, parsed.parentId, JSON.stringify(parsed))
    return parsed
  }
  patchCall(id: string, patch: Partial<AgentCall>): AgentCall { return this.saveCall({ ...this.call(id), ...patch }) }
  deleteCall(id: string): void { this.db.prepare('DELETE FROM agent_calls WHERE id = ?').run(id) }
}
