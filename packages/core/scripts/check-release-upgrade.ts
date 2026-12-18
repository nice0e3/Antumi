import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { gt, rcompare, valid } from 'semver'
import { connectRpc, coreUrl } from '@antumi/protocol'
import { readCoreEndpoint } from '@antumi/protocol/node'
import { applyLegacyMigrations } from '../src/legacy-database'
import { MIGRATIONS } from '../src/task-store'

const taskId = '10000000-0000-4000-8000-000000000001'
const conversationId = '10000000-0000-4000-8000-000000000002'
const coreEntry = fileURLToPath(new URL('../src/main.ts', import.meta.url))
const taskStoreFile = 'packages/core/src/task-store.ts'

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function releasedMigrations(tag: string): string[] {
  const text = git('show', `refs/tags/${tag}:${taskStoreFile}`)
  // Read the tag's SQL and its local constants without loading the released core or its dependencies.
  const match = text.match(/^(const [\s\S]*?)^export (const MIGRATIONS = \[[\s\S]*?^\])/m)
  assert.ok(match, `${tag} has no migrations list`)
  const result: unknown = runInNewContext(`${match[1]}${match[2]}\nMIGRATIONS`, {}, { timeout: 1000 })
  assert.ok(Array.isArray(result) && result.every((sql) => typeof sql === 'string'), `${tag} has an invalid migrations list`)
  return [...result]
}

async function checkUpgrade(tag: string, migrations: readonly string[]): Promise<void> {
  const home = await mkdtemp(path.join(tmpdir(), 'antumi-release-upgrade-'))
  try {
    const db = new DatabaseSync(path.join(home, 'antumi.db'))
    try {
      applyLegacyMigrations(db, migrations)
      db.prepare("INSERT INTO tasks (id, title, status, agent, created_at, updated_at) VALUES (?, 'Release task', 'pending', 'codex', 1, 1)").run(taskId)
      db.prepare(`INSERT INTO conversations (id, title, title_locked, agent, workspace_path, project_paths, managed_workspace, task_id, created_at, updated_at)
        VALUES (?, 'Release conversation', 0, 'codex', ?, ?, 0, ?, 1, 1)`).run(conversationId, home, JSON.stringify([home]), taskId)
    } finally {
      db.close()
    }
    await checkCore(home)
    console.log(`${tag} → current core: task and conversation retained`)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

async function checkCore(home: string): Promise<void> {
  const child = spawn(process.execPath, ['--import', 'tsx', coreEntry], {
    env: { ...process.env, ANTUMI_HOME: home, ANTUMI_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs = (logs + String(chunk)).slice(-12000) })
  child.stderr.on('data', (chunk) => { logs = (logs + String(chunk)).slice(-12000) })
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
  let spawnError: Error | undefined
  child.once('error', (error) => { spawnError = error })
  try {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError
      assert.ok(child.exitCode === null && child.signalCode === null, 'Core exited before accepting connections')
      const endpoint = await readCoreEndpoint(home)
      if (endpoint) {
        assert.equal(endpoint.pid, child.pid)
        const rpc = await connectRpc(coreUrl(endpoint))
        try {
          const [tasks, conversations] = await Promise.race([
            Promise.all([rpc.call('tasks.list', {}), rpc.call('conversations.list', { includeTasks: true })]),
            delay(10_000, undefined, { ref: false }).then(() => { throw new Error('Reading upgraded data timed out') })
          ])
          assert.ok(tasks.some((task) => task.id === taskId && task.title === 'Release task'))
          assert.ok(conversations.some((conversation) =>
            conversation.id === conversationId && conversation.title === 'Release conversation' &&
            conversation.taskId === taskId && conversation.projectPaths.includes(home)))
          return
        } finally {
          rpc.close()
        }
      }
      await delay(100)
    }
    throw new Error('Core did not publish a connection address')
  } catch (error) {
    console.error(logs)
    throw error
  } finally {
    child.kill()
    if (await Promise.race([exited.then(() => true), delay(5000, false, { ref: false })]) === false) {
      child.kill('SIGKILL')
      await exited
    }
  }
}

const candidate = process.env.RELEASE_TAG
const tags = git('tag', '--list', 'v*').split('\n').filter((tag) => valid(tag) && (!candidate || gt(candidate, tag))).sort(rcompare)
const stable = tags.find((tag) => !tag.includes('-'))
assert.ok(stable, 'Fetch release tags before checking upgrades')
for (const tag of tags.slice(0, tags.indexOf(stable) + 1)) {
  const migrations = releasedMigrations(tag)
  assert.deepEqual(MIGRATIONS.slice(0, migrations.length), migrations, `Published migrations changed in ${tag}`)
  await checkUpgrade(tag, migrations)
}
