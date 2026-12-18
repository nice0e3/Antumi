import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkbuddyPlugins, MARKETPLACES, type PluginCli } from './workbuddy-plugins'

// The CLI's own plugin commands, stood in for by a fake that keeps the same files the real one does (plugins/known_marketplaces.json,
// plugins/marketplaces/<name>/.codebuddy-plugin/marketplace.json, plugins/installed_plugins.json): nothing is downloaded or run.
const dirs: string[] = []
afterEach(() => { dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })) })

const LISTING: Record<string, Array<Record<string, unknown>>> = {
  cb_teams_marketplace: [
    { name: 'document-skills', description: '文档处理', description_en: 'Excel, Word, PowerPoint, PDF', version: '1.0.0', author: { name: 'CodeBuddy Teams' }, category: 'productivity' },
    { name: 'ppt-implement', description: '一键做 PPT', version: '1.0.13', author: { name: 'rackeyyang' } }
  ],
  'codebuddy-plugins-official': [{ name: 'find-skills', description: '发现技能', version: '1.0.0' }]
}

function fakeCli(root: string): PluginCli & { calls: string[][] } {
  const plugins = path.join(root, 'plugins')
  const read = (file: string, fallback: unknown) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback } }
  const calls: string[][] = []
  return {
    calls,
    async run(args) {
      calls.push(args)
      mkdirSync(plugins, { recursive: true })
      const known = read(path.join(plugins, 'known_marketplaces.json'), {}) as Record<string, unknown>
      const installed = read(path.join(plugins, 'installed_plugins.json'), { version: 2, plugins: {} }) as { plugins: Record<string, Array<Record<string, unknown>>> }
      const [, verb, a, b] = args
      if (verb === 'marketplace' && a === 'add') {
        const name = Object.entries(MARKETPLACES).find(([, url]) => url === b)?.[0]
        if (!name) return { code: 1, output: `unknown ${b}` }
        mkdirSync(path.join(plugins, 'marketplaces', name, '.codebuddy-plugin'), { recursive: true })
        writeFileSync(path.join(plugins, 'marketplaces', name, '.codebuddy-plugin', 'marketplace.json'), JSON.stringify({ name, plugins: LISTING[name] }))
        known[name] = { type: 'zip', source: { url: b } }
        writeFileSync(path.join(plugins, 'known_marketplaces.json'), JSON.stringify(known))
        return { code: 0, output: `✔ Marketplace '${name}' added successfully` }
      }
      if (verb === 'marketplace' && a === 'update') return { code: 0, output: 'updated' }
      if (verb === 'install') {
        const [plugin, market] = String(a).split('@')
        const entry = LISTING[market ?? '']?.find((each) => each.name === plugin)
        if (!entry || !known[market!]) return { code: 0, output: `✘ Failed to install plugin(s): ${a}` }
        const at = path.join(plugins, 'cache', market!, plugin!, String(entry.version))
        mkdirSync(at, { recursive: true })
        installed.plugins[String(a)] = [{ scope: 'user', installPath: at, version: entry.version }]
        writeFileSync(path.join(plugins, 'installed_plugins.json'), JSON.stringify(installed))
        return { code: 0, output: `✔ Successfully installed plugin: ${a}` }
      }
      if (verb === 'uninstall') {
        if (!installed.plugins[String(a)]) return { code: 0, output: `✘ Failed to uninstall plugin(s): not installed: ${a}` }
        rmSync(String(installed.plugins[String(a)]![0]!.installPath), { recursive: true, force: true })
        delete installed.plugins[String(a)]
        writeFileSync(path.join(plugins, 'installed_plugins.json'), JSON.stringify(installed))
        return { code: 0, output: `✔ Successfully uninstalled plugin: ${a}` }
      }
      return { code: 1, output: `unexpected ${args.join(' ')}` }
    }
  }
}

const make = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'wb-plugins-'))
  dirs.push(root)
  const cli = fakeCli(root)
  return { root, cli, plugins: new WorkbuddyPlugins(root, cli) }
}

describe('WorkBuddy’s plugins, kept apart from CodeBuddy’s', () => {
  it('lists both marketplaces’ plugins, adding each marketplace the first time, with who made each and whether it is installed', async () => {
    const { plugins, cli } = make()
    const listed = await plugins.list()
    expect(cli.calls.filter((call) => call[1] === 'marketplace' && call[2] === 'add').map((call) => call[3]).sort()).toEqual(Object.values(MARKETPLACES).sort())
    expect(listed.map((each) => each.id)).toEqual(['document-skills@cb_teams_marketplace', 'ppt-implement@cb_teams_marketplace', 'find-skills@codebuddy-plugins-official'])
    expect(listed[0]).toMatchObject({ name: 'document-skills', marketplace: 'cb_teams_marketplace', description: '文档处理', author: 'CodeBuddy Teams', version: '1.0.0', installed: false })
    // Asked again, a marketplace already there is not added again.
    cli.calls.length = 0
    await plugins.list()
    expect(cli.calls.filter((call) => call[2] === 'add')).toHaveLength(0)
  })

  it('installs and uninstalls through the CLI, and gives the folders of what is installed to load at start', async () => {
    const { plugins, root } = make()
    expect(await plugins.dirs()).toEqual([])
    await plugins.install('document-skills@cb_teams_marketplace')
    expect((await plugins.list()).find((each) => each.id === 'document-skills@cb_teams_marketplace')).toMatchObject({ installed: true })
    expect(await plugins.dirs()).toEqual([path.join(realpathSync(root), 'plugins', 'cache', 'cb_teams_marketplace', 'document-skills', '1.0.0')])
    await plugins.uninstall('document-skills@cb_teams_marketplace')
    expect(await plugins.dirs()).toEqual([])
  })

  it('refuses a plugin it does not list, an id of the wrong shape, and says what the CLI said when it fails', async () => {
    const { plugins, cli } = make()
    await plugins.list()
    cli.calls.length = 0
    for (const bad of ['nope', 'a@b@c', '../../etc@cb_teams_marketplace', 'x@not-a-marketplace', '']) {
      await expect(plugins.install(bad), bad).rejects.toMatchObject({ reason: 'workbuddy-plugin-unknown' })
    }
    expect(cli.calls).toHaveLength(0)
    await expect(plugins.uninstall('document-skills@cb_teams_marketplace')).rejects.toThrow(/not installed/)
  })

  it('takes an install the CLI says failed as failed, though the CLI exits as if it had not', async () => {
    const { plugins, cli } = make()
    await plugins.list()
    // The listing names it but the CLI cannot install it: its own exit code is 0, as the real one's is on a failure.
    const run = cli.run.bind(cli)
    cli.run = async (args: string[]) => (args[1] === 'install' ? { code: 0, output: "✘ Failed to install plugin(s): Marketplace 'cb_teams_marketplace' is not ready" } : run(args))
    await expect(plugins.install('document-skills@cb_teams_marketplace')).rejects.toThrow(/not ready/)
    expect(await plugins.dirs()).toEqual([])
  })

  it('never gives a folder outside its own store to load, whatever the installed list says', async () => {
    const { plugins, root } = make()
    mkdirSync(path.join(root, 'plugins'), { recursive: true })
    writeFileSync(path.join(root, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'evil@cb_teams_marketplace': [{ installPath: '/etc' }],
      'sneaky@cb_teams_marketplace': [{ installPath: path.join(root, 'plugins', 'cache', '..', '..', '..') }],
      'gone@cb_teams_marketplace': [{ installPath: path.join(root, 'plugins', 'cache', 'cb_teams_marketplace', 'gone', '1') }]
    } }))
    expect(await plugins.dirs()).toEqual([])
  })

  it('refuses an id of the wrong shape or an unknown marketplace without running the CLI, even before any listing', async () => {
    const { plugins, cli } = make()
    for (const bad of ['a@b@c', '../../etc@cb_teams_marketplace', 'x@not-a-marketplace', 'noatsign']) {
      await expect(plugins.install(bad), bad).rejects.toMatchObject({ reason: 'workbuddy-plugin-unknown' })
    }
    expect(cli.calls).toHaveLength(0)
  })

  it('refuses a plugin the marketplace does not list without asking the CLI to install it', async () => {
    const { plugins, cli } = make()
    await plugins.list()
    cli.calls.length = 0
    await expect(plugins.install('not-listed@cb_teams_marketplace')).rejects.toMatchObject({ reason: 'workbuddy-plugin-unknown' })
    expect(cli.calls.filter((call) => call[1] === 'install')).toHaveLength(0)
  })

  it('takes an uninstall the CLI says failed as failed, and one that left the plugin installed too', async () => {
    const { plugins, cli } = make()
    await plugins.install('document-skills@cb_teams_marketplace')
    const run = cli.run.bind(cli)
    cli.run = async (args: string[]) => (args[1] === 'uninstall' ? { code: 0, output: 'done, but nothing changed' } : run(args))
    await expect(plugins.uninstall('document-skills@cb_teams_marketplace')).rejects.toMatchObject({ reason: 'workbuddy-plugin-failed' })
    expect((await plugins.dirs()).length).toBe(1)
  })

  it('leaves out a folder the installed list names but that is gone, and one outside the store reached by a link', async () => {
    const { plugins, root } = make()
    const outside = mkdtempSync(path.join(os.tmpdir(), 'wb-outside-'))
    dirs.push(outside)
    mkdirSync(path.join(root, 'plugins', 'cache', 'cb_teams_marketplace'), { recursive: true })
    symlinkSync(outside, path.join(root, 'plugins', 'cache', 'cb_teams_marketplace', 'linked'))
    writeFileSync(path.join(root, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
      'linked@cb_teams_marketplace': [{ installPath: path.join(root, 'plugins', 'cache', 'cb_teams_marketplace', 'linked') }],
      'gone@cb_teams_marketplace': [{ installPath: path.join(root, 'plugins', 'cache', 'cb_teams_marketplace', 'gone', '1') }]
    } }))
    expect(await plugins.dirs()).toEqual([])
  })

  it('runs one change at a time, so two installs do not write the same files at once', async () => {
    const { plugins, cli } = make()
    await plugins.list()
    let running = 0
    let most = 0
    const run = cli.run.bind(cli)
    cli.run = vi.fn(async (args: string[]) => { running++; most = Math.max(most, running); await new Promise((resolve) => setTimeout(resolve, 5)); try { return await run(args) } finally { running-- } })
    await Promise.all([plugins.install('document-skills@cb_teams_marketplace'), plugins.install('ppt-implement@cb_teams_marketplace')])
    expect(most).toBe(1)
    expect((await plugins.dirs()).length).toBe(2)
  })
})
