import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  AppliedCodingRule,
  CodingRule,
  CodingRuleFields,
  MAX_CODING_RULES,
  StageRuleSnapshot,
  UnmatchedCodingRule
} from '@antumi/protocol'
import { Rejection } from './rejection'

const RULE_SELECT = `SELECT id, name, description, content, scope, project_path AS projectPath,
  agents, work_mode AS workMode, precedence, trigger, enabled, sort_order AS sortOrder,
  created_at AS createdAt, updated_at AS updatedAt
  FROM coding_rules ORDER BY sort_order, created_at, rowid`

const SNAPSHOT_SELECT = `SELECT conversation_id AS conversationId, stage_id AS stageId, agent, delivery,
  built_at AS builtAt, total_chars AS totalChars, budget_chars AS budgetChars,
  rendered_note AS renderedNote, applied_json AS appliedJson, skipped_json AS skippedJson,
  unmatched_json AS unmatchedJson
  FROM conversation_rule_snapshots`

const RuleRow = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  content: z.string(),
  scope: z.string(),
  projectPath: z.string().nullable(),
  agents: z.string().nullable(),
  workMode: z.string(),
  precedence: z.string(),
  trigger: z.string(),
  enabled: z.number(),
  sortOrder: z.number(),
  createdAt: z.number(),
  updatedAt: z.number()
})

const SnapshotRow = z.object({
  conversationId: z.string(),
  stageId: z.string(),
  agent: z.string(),
  delivery: z.string(),
  builtAt: z.number(),
  totalChars: z.number(),
  budgetChars: z.number(),
  renderedNote: z.string(),
  appliedJson: z.string(),
  skippedJson: z.string(),
  unmatchedJson: z.string()
})

function parseJson<T>(raw: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const parsed = schema.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : fallback
  } catch {
    return fallback
  }
}

function parseRule(row: unknown): CodingRule {
  const raw = RuleRow.parse(row)
  return CodingRule.parse({
    ...raw,
    agents: raw.agents === null ? null : parseJson(raw.agents, z.array(z.string()), []),
    enabled: raw.enabled !== 0
  })
}

export type StoredStageRuleSnapshot = {
  snapshot: StageRuleSnapshot
  renderedNote: string
}

function parseSnapshot(row: unknown): StoredStageRuleSnapshot {
  const raw = SnapshotRow.parse(row)
  const snapshot = StageRuleSnapshot.parse({
    conversationId: raw.conversationId,
    stageId: raw.stageId,
    agent: raw.agent,
    delivery: raw.delivery,
    builtAt: raw.builtAt,
    totalChars: raw.totalChars,
    budgetChars: raw.budgetChars,
    applied: parseJson(raw.appliedJson, z.array(AppliedCodingRule), []),
    skippedByBudget: parseJson(raw.skippedJson, z.array(UnmatchedCodingRule), []),
    unmatched: parseJson(raw.unmatchedJson, z.array(UnmatchedCodingRule), [])
  })
  return { snapshot, renderedNote: raw.renderedNote }
}

// Persistent store for unified coding rules and per-stage frozen snapshots (tables created by
// TaskStore's migrations). Holds no domain policy; CodingRuleService enforces scope & eligibility.
export class CodingRuleStore {
  private readonly db: DatabaseSync
  private closed = false

  constructor(file: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  list(): CodingRule[] {
    return this.db.prepare(RULE_SELECT).all().map(parseRule)
  }

  find(id: string): CodingRule | null {
    const row = this.db.prepare(`SELECT id, name, description, content, scope, project_path AS projectPath,
      agents, work_mode AS workMode, precedence, trigger, enabled, sort_order AS sortOrder,
      created_at AS createdAt, updated_at AS updatedAt FROM coding_rules WHERE id = ?`).get(id)
    return row ? parseRule(row) : null
  }

  get(id: string): CodingRule {
    const found = this.find(id)
    if (!found) throw new Rejection('coding-rule-not-found', '这条编码规则已经被删除了')
    return found
  }

  save(input: CodingRuleFields & { id?: string }): CodingRule {
    const parsed = CodingRuleFields.parse(input)
    const agents = parsed.agents && parsed.agents.length > 0 ? JSON.stringify([...new Set(parsed.agents)]) : null
    const projectPath = parsed.scope === 'project' ? parsed.projectPath : null
    if (parsed.scope === 'project' && !projectPath) {
      throw new Rejection('invalid-params', '项目级规则必须指定项目路径')
    }
    if (input.id) {
      const current = this.get(input.id)
      const at = Math.max(this.now(), current.updatedAt + 1)
      this.db.prepare(`UPDATE coding_rules
        SET name = ?, description = ?, content = ?, scope = ?, project_path = ?, agents = ?,
            work_mode = ?, precedence = ?, trigger = ?, enabled = ?, updated_at = ?
        WHERE id = ?`).run(
        parsed.name, parsed.description, parsed.content, parsed.scope, projectPath, agents,
        parsed.workMode, parsed.precedence, parsed.trigger, Number(parsed.enabled), at, input.id
      )
      return this.get(input.id)
    }
    if (this.count() >= MAX_CODING_RULES) {
      throw new Rejection('coding-rules-full', `最多保存 ${MAX_CODING_RULES} 条编码规则`)
    }
    const id = randomUUID()
    const at = this.now()
    const order = this.nextOrder()
    this.db.prepare(`INSERT INTO coding_rules
      (id, name, description, content, scope, project_path, agents, work_mode, precedence, trigger, enabled, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, parsed.name, parsed.description, parsed.content, parsed.scope, projectPath, agents,
      parsed.workMode, parsed.precedence, parsed.trigger, Number(parsed.enabled), order, at, at
    )
    return this.get(id)
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM coding_rules WHERE id = ?').run(id).changes > 0
  }

  reorder(ids: readonly string[]): CodingRule[] {
    const existing = this.list()
    const known = new Set(existing.map((rule) => rule.id))
    const seen = new Set<string>()
    const ordered: string[] = []
    for (const id of ids) {
      if (known.has(id) && !seen.has(id)) {
        seen.add(id)
        ordered.push(id)
      }
    }
    for (const rule of existing) {
      if (!seen.has(rule.id)) ordered.push(rule.id)
    }
    this.db.exec('BEGIN')
    try {
      const update = this.db.prepare('UPDATE coding_rules SET sort_order = ? WHERE id = ?')
      ordered.forEach((id, index) => update.run(index, id))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.list()
  }

  saveSnapshot(snapshot: StageRuleSnapshot, renderedNote: string): void {
    this.db.prepare(`INSERT INTO conversation_rule_snapshots
      (conversation_id, stage_id, agent, delivery, built_at, total_chars, budget_chars, rendered_note, applied_json, skipped_json, unmatched_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id, stage_id) DO UPDATE SET
        agent = excluded.agent,
        delivery = excluded.delivery,
        built_at = excluded.built_at,
        total_chars = excluded.total_chars,
        budget_chars = excluded.budget_chars,
        rendered_note = excluded.rendered_note,
        applied_json = excluded.applied_json,
        skipped_json = excluded.skipped_json,
        unmatched_json = excluded.unmatched_json`).run(
      snapshot.conversationId,
      snapshot.stageId,
      snapshot.agent,
      snapshot.delivery,
      snapshot.builtAt,
      snapshot.totalChars,
      snapshot.budgetChars,
      renderedNote,
      JSON.stringify(snapshot.applied),
      JSON.stringify(snapshot.skippedByBudget),
      JSON.stringify(snapshot.unmatched)
    )
  }

  snapshots(conversationId: string): StoredStageRuleSnapshot[] {
    return this.db
      // As the stages started: one going on with an earlier stage's session keeps its build time.
      .prepare(`${SNAPSHOT_SELECT} WHERE conversation_id = ? ORDER BY rowid`)
      .all(conversationId)
      .map(parseSnapshot)
  }

  snapshot(conversationId: string, stageId: string): StoredStageRuleSnapshot | null {
    const row = this.db
      .prepare(`${SNAPSHOT_SELECT} WHERE conversation_id = ? AND stage_id = ?`)
      .get(conversationId, stageId)
    return row ? parseSnapshot(row) : null
  }

  dropSnapshots(conversationId: string): void {
    this.db.prepare('DELETE FROM conversation_rule_snapshots WHERE conversation_id = ?').run(conversationId)
  }

  private count(): number {
    return z.object({ count: z.number() }).parse(this.db.prepare('SELECT count(*) AS count FROM coding_rules').get()).count
  }

  private nextOrder(): number {
    const row = z.object({ max: z.number().nullable() }).parse(this.db.prepare('SELECT max(sort_order) AS max FROM coding_rules').get())
    return row.max === null ? 0 : row.max + 1
  }
}
