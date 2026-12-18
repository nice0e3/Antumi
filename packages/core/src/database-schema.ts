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

  function check(db: DatabaseSync, expected: readonly string[], target: number, current: number) {
    if (expected.length === 0) return
    const actual = new Set(schemaEntries(db))
    const missing = expected.filter((entry) => !actual.has(entry))
    if (missing.length > 0) {
      throw new Error(`Antumi database schema is incomplete (user_version=${current}, checking migration ${target}): missing ${missing.join(', ')}`)
    }
  }

  return {
    verifyMigration(db: DatabaseSync, target: number, current: number) {
      if (!additions) replay(true)
      check(db, additions?.[target - 1] ?? [], target, current)
    },
    verify(db: DatabaseSync, target: number, current: number) {
      if (!latest) replay(false)
      check(db, latest ?? [], target, current)
    }
  }
}
