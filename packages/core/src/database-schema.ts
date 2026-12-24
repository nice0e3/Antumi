import { DatabaseSync } from 'node:sqlite'

function schemaEntries(db: DatabaseSync): string[] {
  return db.prepare(`
    SELECT 'table ' || name AS entry FROM sqlite_schema
      WHERE type = 'table' AND name NOT GLOB 'sqlite_*'
    UNION ALL
    SELECT 'column ' || tables.name || '.' || cols.name
      FROM sqlite_schema AS tables, pragma_table_xinfo(tables.name) AS cols
      WHERE tables.type = 'table' AND tables.name NOT GLOB 'sqlite_*'
    ORDER BY entry
  `).all().map(({ entry }) => String(entry))
}

// Split a migration into its statements. Quotes are tracked so a semicolon in a default value
// or a check expression never ends one.
function statements(sql: string): string[] {
  const out: string[] = []
  let current = ''
  let quote: string | undefined
  for (const character of sql) {
    current += character
    if (quote) {
      if (character === quote) quote = undefined
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      quote = character
      continue
    }
    if (character === ';') {
      out.push(current)
      current = ''
    }
  }
  return out.map((statement) => statement.trim()).filter(Boolean)
}

// Whether a statement adds something the database does not have yet.
function absent(db: DatabaseSync, statement: string): boolean {
  const [, table] = /^create\s+table\s+(?:if\s+not\s+exists\s+)?(\w+)/i.exec(statement) ?? []
  if (table) return !db.prepare(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?`).get(table)
  const [, index] = /^create\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?(\w+)/i.exec(statement) ?? []
  if (index) return !db.prepare(`SELECT 1 FROM sqlite_schema WHERE name = ?`).get(index)
  const [, table2, column] = /^alter\s+table\s+(\w+)\s+add\s+column\s+(\w+)/i.exec(statement) ?? []
  if (table2 && column) return !db.prepare(`SELECT 1 FROM pragma_table_xinfo(?) WHERE name = ?`).get(table2, column)
  return false
}

export function databaseSchemaChecks(migrations: readonly string[]) {
  let latest: string[] | undefined
  let additions: string[][] | undefined

  function replay(trackAdditions: boolean) {
    // The reference contains no user data. Only upgrades need intermediate checkpoints.
    const reference = new DatabaseSync(':memory:')
    try {
      if (!trackAdditions) {
        for (const sql of migrations) reference.exec(sql)
        latest = schemaEntries(reference)
        return
      }
      let previous = new Set<string>()
      additions = migrations.map((sql) => {
        reference.exec(sql)
        const entries = schemaEntries(reference)
        const added = entries.filter((entry) => !previous.has(entry))
        previous = new Set(entries)
        return added
      })
      latest = [...previous]
    } finally {
      reference.close()
    }
  }

  function gaps(db: DatabaseSync): string[] {
    if (!latest) replay(false)
    const actual = new Set(schemaEntries(db))
    return (latest ?? []).filter((entry) => !actual.has(entry))
  }

  return {
    verifyMigration(db: DatabaseSync, target: number, current: number) {
      if (!additions) replay(true)
      const missing = (additions?.[target - 1] ?? []).filter((entry) => !new Set(schemaEntries(db)).has(entry))
      if (missing.length > 0) {
        throw new Error(`Antumi database schema is incomplete (user_version=${current}, checking migration ${target}): missing ${missing.join(', ')}`)
      }
    },
    verify(db: DatabaseSync, target: number, current: number) {
      const missing = gaps(db)
      if (missing.length > 0) {
        throw new Error(`Antumi database schema is incomplete (user_version=${current}, checking migration ${target}): missing ${missing.join(', ')}`)
      }
    },
    /**
     * A database another build wrote ahead of this one. Its version says nothing about what this
     * build needs, so add what is missing instead of refusing to open it. A statement the other
     * build made inapplicable — an index on a column it dropped — simply does not apply; the
     * verify that follows reports whatever is still missing.
     */
    fillGaps(db: DatabaseSync) {
      for (const sql of migrations) {
        for (const statement of statements(sql)) {
          if (!absent(db, statement)) continue
          try {
            db.exec(statement)
          } catch {}
        }
      }
    }
  }
}
