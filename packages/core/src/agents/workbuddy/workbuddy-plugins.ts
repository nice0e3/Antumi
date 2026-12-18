import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { launchFile } from '@antumi/protocol/node'
import { buildActiveAgentChildEnv, refreshActiveAgentProxy } from '../../agent-proxy'
import { Rejection } from '../../rejection'

// WorkBuddy's plugins (its skills, its experts' tool chains): installed from the two marketplaces its own app ships with, by the
// published CLI's own commands, into a store of WorkBuddy's own that every WorkBuddy account shares and CodeBuddy never sees. At a
// start, what is installed there is handed to the CLI as plugin folders (--plugin-dir), so no account's config is touched.

// The marketplaces the WorkBuddy app lists (its product.json builtInMarketplaces), both public downloads.
export const MARKETPLACES: Record<string, string> = {
  cb_teams_marketplace: 'https://download.codebuddy.cn/plugin-marketplace/cb_teams_marketplace.zip',
  'codebuddy-plugins-official': 'https://download.codebuddy.cn/plugin-marketplace/codebuddy-plugins-official.zip'
}

export type PluginCli = { run(args: string[]): Promise<{ code: number | null; output: string }> }

export type WorkbuddyPlugin = {
  id: string; name: string; marketplace: string
  description: string; author: string | null; version: string | null; category: string | null
  installed: boolean
}

// A plugin as the CLI names one: <name>@<marketplace>, the name of letters, digits, dots, dashes and underscores.
const ID = /^([A-Za-z0-9][A-Za-z0-9._-]{0,99})@([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/

const execute = promisify(execFile)

// The published CLI, run with its config folder pointed at the store. Its plugin commands exit 0 whether they worked or not, so what they
// did is read back from the files they keep, never from the exit code.
export function codebuddyPluginCli(store: string, command: () => Promise<string>): PluginCli {
  return {
    async run(args) {
      await refreshActiveAgentProxy()
      const launch = launchFile(await command(), args, buildActiveAgentChildEnv('workbuddy', { CODEBUDDY_CONFIG_DIR: store }))
      try {
        const result = await execute(launch.file, launch.args, { env: launch.env, timeout: 5 * 60_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true })
        return { code: 0, output: `${result.stdout}\n${result.stderr}` }
      } catch (error) {
        const failed = error as { code?: number; stdout?: string; stderr?: string; message?: string }
        return { code: typeof failed.code === 'number' ? failed.code : 1, output: `${failed.stdout ?? ''}\n${failed.stderr ?? ''}\n${failed.message ?? ''}` }
      }
    }
  }
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

async function json(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

// What the CLI said, without its noise, for a message.
function said(output: string): string {
  const lines = output.split('\n').map((line) => line.trim()).filter(Boolean)
  return (lines.find((line) => line.startsWith('✘')) ?? lines.at(-1) ?? '').replace(/^✘\s*/, '').slice(0, 300)
}

export class WorkbuddyPlugins {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly store: string, private readonly cli: PluginCli) {}

  private get folder(): string { return path.join(this.store, 'plugins') }

  // One change at a time: the CLI rewrites the same files on each.
  private serially<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => {}).then(work)
    this.chain = next
    return next
  }

  private async known(): Promise<Record<string, unknown>> {
    return record(await json(path.join(this.folder, 'known_marketplaces.json')))
  }

  private async installed(): Promise<Record<string, unknown>> {
    return record(record(await json(path.join(this.folder, 'installed_plugins.json'))).plugins)
  }

  // Each marketplace not yet in the store is added (downloaded) once.
  private async ensureMarketplaces(): Promise<void> {
    const known = await this.known()
    for (const [name, url] of Object.entries(MARKETPLACES)) {
      if (known[name]) continue
      const result = await this.cli.run(['plugin', 'marketplace', 'add', url])
      if (!(await this.known())[name]) throw new Rejection('workbuddy-plugin-failed', `没能添加 WorkBuddy 的插件市场 ${name}：${said(result.output)}`)
    }
  }

  private async listing(): Promise<WorkbuddyPlugin[]> {
    const installed = await this.installed()
    const out: WorkbuddyPlugin[] = []
    for (const marketplace of Object.keys(MARKETPLACES)) {
      const manifest = record(await json(path.join(this.folder, 'marketplaces', marketplace, '.codebuddy-plugin', 'marketplace.json')))
      for (const raw of Array.isArray(manifest.plugins) ? manifest.plugins : []) {
        const entry = record(raw)
        const name = text(entry.name)
        if (!name || !ID.test(`${name}@${marketplace}`)) continue
        const author = record(entry.author)
        out.push({
          id: `${name}@${marketplace}`, name, marketplace,
          description: text(entry.description) ?? text(entry.description_en) ?? '',
          author: text(author.name) ?? text(entry.author), version: text(entry.version), category: text(entry.category),
          installed: Boolean(installed[`${name}@${marketplace}`])
        })
      }
    }
    return out
  }

  // Every plugin the two marketplaces offer, and whether each is installed. The first ask downloads the marketplaces.
  async list(): Promise<WorkbuddyPlugin[]> {
    return this.serially(async () => {
      await this.ensureMarketplaces()
      return this.listing()
    })
  }

  // Installs a plugin the marketplaces list (anything else is refused before the CLI is run).
  async install(id: string): Promise<WorkbuddyPlugin> {
    return this.serially(async () => {
      const match = ID.exec(id)
      if (!match || !MARKETPLACES[match[2]!]) throw new Rejection('workbuddy-plugin-unknown', `没有这个插件：${id}`)
      await this.ensureMarketplaces()
      const listed = (await this.listing()).find((each) => each.id === id)
      if (!listed) throw new Rejection('workbuddy-plugin-unknown', `插件市场里没有 ${id}`)
      const result = await this.cli.run(['plugin', 'install', id])
      const after = (await this.listing()).find((each) => each.id === id)
      if (!after?.installed) throw new Rejection('workbuddy-plugin-failed', `没能安装 ${id}：${said(result.output)}`)
      return after
    })
  }

  async uninstall(id: string): Promise<void> {
    return this.serially(async () => {
      if (!ID.test(id)) throw new Rejection('workbuddy-plugin-unknown', `没有这个插件：${id}`)
      const result = await this.cli.run(['plugin', 'uninstall', id])
      if ((await this.installed())[id]) throw new Rejection('workbuddy-plugin-failed', `没能卸载 ${id}：${said(result.output)}`)
      if (/✘/.test(result.output)) throw new Rejection('workbuddy-plugin-failed', `没能卸载 ${id}：${said(result.output)}`)
    })
  }

  // The folders of what is installed, to hand the CLI at a start: only those inside the store's own cache that are there.
  async dirs(): Promise<string[]> {
    const cache = path.join(this.folder, 'cache')
    if (!existsSync(cache)) return []
    const root = realpathSync(cache)
    const out: string[] = []
    for (const entries of Object.values(await this.installed())) {
      for (const raw of Array.isArray(entries) ? entries : []) {
        const at = text(record(raw).installPath)
        if (!at || !existsSync(at)) continue
        const real = realpathSync(at)
        if (real.startsWith(root + path.sep)) out.push(real)
      }
    }
    return [...new Set(out)]
  }
}
