import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assetStem, copyPlugin, extractPlugin, githubPluginPackages, packagePath, readManifest, stagePlugin } from './plugin-package'
import { packFixture, pluginFixture, pluginZip } from './plugin-fixtures'

describe('plugin packages', () => {
  let root: string
  beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'antumi-plugin-package-')) })
  afterEach(async () => { vi.unstubAllGlobals(); await rm(root, { recursive: true, force: true }) })

  it.each(['../outside.js', '/outside.js', 'C:/outside.js', 'dir/../../outside.js', 'dir\\outside.js', 'dir./outside.js'])('rejects unsafe path %s', (name) => {
    expect(() => packagePath(root, name)).toThrow()
  })

  it('extracts a ZIP and rejects traversal and case-insensitive duplicate names', async () => {
    await extractPlugin(pluginZip({ 'manifest.json': '{}', 'lib/main.mjs': 'export {}' }), root)
    expect(await readFile(path.join(root, 'lib/main.mjs'), 'utf8')).toBe('export {}')
    await expect(extractPlugin(pluginZip({ '../outside.mjs': '' }), root)).rejects.toThrow()
    await expect(extractPlugin(pluginZip({ 'a.js': '', 'A.js': '' }), root)).rejects.toThrow('重名')
  })

  it('rejects symlink and native-code packages', async () => {
    const from = path.join(root, 'from')
    const to = path.join(root, 'to')
    await mkdir(from); await mkdir(to)
    const outside = path.join(root, 'outside')
    await mkdir(outside)
    await symlink(outside, path.join(from, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(copyPlugin(from, to)).rejects.toThrow('符号链接')
    await expect(extractPlugin(pluginZip({ 'addon.node': 'binary' }), to)).rejects.toThrow('纯 JS')
  })

  it('checks compatibility and entry traversal before executing anything', async () => {
    const manifest = await pluginFixture(root)
    await expect(readManifest(root, '2.0.0')).rejects.toThrow('不兼容')
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ ...manifest, entry: { runtime: 'node', main: '../outside.mjs' } }))
    await expect(readManifest(root, '0.15.11')).rejects.toThrow('路径')
  })

  it.each(['0.19.6', '0.19.6-beta.1', '0.19.6-beta.2', '0.20.0-rc.1'])('accepts compatible stable and prerelease hosts: %s', async (version) => {
    const manifest = await pluginFixture(root)
    await expect(readManifest(root, version)).resolves.toEqual(manifest)
  })

  it.each(['0.14.99', '0.14.99-beta.2', '1.0.0', '1.1.0-beta.1', '2.0.0', 'invalid'])('rejects hosts outside the declared range or invalid: %s', async (version) => {
    await pluginFixture(root)
    await expect(readManifest(root, version)).rejects.toThrow('不兼容')
  })

  it('accepts page assets but refuses fonts', async () => {
    await extractPlugin(pluginZip(Object.fromEntries(['html', 'css', 'svg', 'png', 'jpg', 'jpeg', 'webp', 'gif'].map((extension) => [`page/asset.${extension}`, 'asset']))), root)
    await expect(extractPlugin(pluginZip({ 'page/font.woff2': 'font' }), root)).rejects.toThrow()
    const from = path.join(root, 'font-input')
    const to = path.join(root, 'font-output')
    await mkdir(from); await mkdir(to)
    await writeFile(path.join(from, 'font.woff2'), 'font')
    await expect(copyPlugin(from, to)).rejects.toThrow()
  })

  it.each(['index.html', 'page/missing.html', '../page.html', 'page/index.js'])('refuses invalid page entry %s', async (entry) => {
    const manifest = await pluginFixture(root)
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ ...manifest, contributes: { pages: [{ id: 'demo', label: 'Demo', entry }] } }))
    await expect(readManifest(root, '0.19.6')).rejects.toThrow()
  })

  it('names a missing page entry without its path, and keeps the backend out of a page directory', async () => {
    const manifest = await pluginFixture(root)
    const page = (entry: string) => JSON.stringify({ ...manifest, contributes: { pages: [{ id: 'demo', label: 'Demo', entry }] } })
    await writeFile(path.join(root, 'manifest.json'), page('gone/index.html'))
    await expect(readManifest(root, '0.19.6')).rejects.toThrow(/^找不到插件页面入口$/)
    await mkdir(path.join(root, 'dist'))
    await writeFile(path.join(root, 'dist/index.html'), '<!doctype html>')
    await writeFile(path.join(root, 'dist/main.mjs'), '')
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ ...JSON.parse(page('dist/index.html')), entry: { runtime: 'node', main: 'dist/main.mjs' } }))
    await expect(readManifest(root, '0.19.6')).rejects.toThrow('不能包含插件入口')
  })

  it('refuses duplicate pages and checks the host before an unfamiliar manifest shape', async () => {
    const manifest = await pluginFixture(root, { source: null, pages: [{ id: 'demo', label: 'Demo', entry: 'page/index.html' }] })
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ ...manifest, contributes: { pages: [...manifest.contributes.pages, ...manifest.contributes.pages] } }))
    await expect(readManifest(root, '0.19.6')).rejects.toThrow('重复')
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({ ...manifest, engines: { antumi: '>=9.0.0' }, contributes: { future: true } }))
    await expect(readManifest(root, '0.19.6')).rejects.toThrow('插件版本无效或不兼容当前 Antumi')
  })

  it('lists every ZIP on the latest release and refuses a release with none', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/releases/latest')) return Response.json({ tag_name: 'v2', assets: [
        { name: 'linuxdo.zip', browser_download_url: 'https://github.com/demo/plugin/releases/download/v2/linuxdo.zip' },
        { name: 'notes.txt', browser_download_url: 'https://github.com/demo/plugin/releases/download/v2/notes.txt' },
        { name: 'v2ex.zip', browser_download_url: 'https://github.com/demo/plugin/releases/download/v2/v2ex.zip' }
      ] })
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    await expect(githubPluginPackages('demo/plugin')).resolves.toEqual({ tag: 'v2', packages: ['linuxdo.zip', 'v2ex.zip'] })
    fetch.mockResolvedValue(Response.json({ tag_name: 'v2', assets: [] }))
    await expect(githubPluginPackages('demo/plugin')).rejects.toThrow('必须有一个插件 ZIP')
  })

  it('downloads only the selected release asset and requires an unambiguous ZIP', async () => {
    const archive = pluginZip({ 'main.mjs': 'export {}' })
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return url.startsWith('https://api.github.com/')
        ? new Response(JSON.stringify({ tag_name: 'v1', assets: [{ name: 'plugin.zip', browser_download_url: 'https://github.com/demo/plugin/releases/download/v1/plugin.zip' }] }))
        : new Response(new Uint8Array(archive))
    })
    await stagePlugin({ kind: 'github', repository: 'demo/plugin', tag: 'v1' }, root)
    expect(calls).toEqual(['https://api.github.com/repos/demo/plugin/releases/tags/v1', 'https://github.com/demo/plugin/releases/download/v1/plugin.zip'])
    expect(await readFile(path.join(root, 'main.mjs'), 'utf8')).toBe('export {}')
  })

  it('finds the release on its pages when the API refuses, for a tag and for the latest', async () => {
    const archive = pluginZip({ 'main.mjs': 'export {}' })
    const page = '<ul><li><a href="/demo/plugin/releases/download/v2/plugin.zip">plugin.zip</a></li><li><a href="/demo/plugin/archive/refs/tags/v2.zip">Source code</a></li></ul>'
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      if (url.startsWith('https://api.github.com/')) return new Response('rate limited', { status: calls.length === 1 ? 403 : 429 })
      if (url === 'https://github.com/demo/plugin/releases/latest') return new Response(null, { status: 302, headers: { location: 'https://github.com/demo/plugin/releases/tag/v2' } })
      if (url === 'https://github.com/demo/plugin/releases/expanded_assets/v2') return new Response(page)
      if (url === 'https://github.com/demo/plugin/releases/download/v2/plugin.zip') return new Response(new Uint8Array(archive))
      return new Response('', { status: 404 })
    })
    await stagePlugin({ kind: 'github', repository: 'demo/plugin', tag: 'v2' }, path.join(root, 'tagged'))
    expect(calls).toEqual(['https://api.github.com/repos/demo/plugin/releases/tags/v2', 'https://github.com/demo/plugin/releases/expanded_assets/v2', 'https://github.com/demo/plugin/releases/download/v2/plugin.zip'])
    calls.length = 0
    await stagePlugin({ kind: 'github', repository: 'demo/plugin' }, path.join(root, 'latest'))
    expect(calls).toEqual(['https://api.github.com/repos/demo/plugin/releases/latest', 'https://github.com/demo/plugin/releases/latest', 'https://github.com/demo/plugin/releases/expanded_assets/v2', 'https://github.com/demo/plugin/releases/download/v2/plugin.zip'])
    expect(await readFile(path.join(root, 'latest', 'main.mjs'), 'utf8')).toBe('export {}')
  })

  it('selects the highest stable version of just one plugin across release pages', async () => {
    const archive = pluginZip({ 'main.mjs': 'export {}' })
    const release = (tag: string, flags = {}) => ({ tag_name: tag, assets: [{ name: 'plugin.zip', browser_download_url: `https://github.com/demo/plugins/releases/download/${tag}/plugin.zip` }], ...flags })
    const first = [release('jira-v99.0.0'), release('github-v3.0.0-beta.1'), release('github-v8.0.0', { draft: true }), release('github-v9.0.0', { prerelease: true }), release('github-v1.9.0')]
    while (first.length < 100) first.push(release('other-v1.0.0'))
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('page=1')) return Response.json(first)
      if (url.endsWith('page=2')) return Response.json([release('github-v1.10.0')])
      if (url === 'https://github.com/demo/plugins/releases/download/github-v1.10.0/plugin.zip') return new Response(new Uint8Array(archive))
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    await stagePlugin({ kind: 'github', repository: 'demo/plugins', tagPrefix: 'github-v' }, root)
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(await readFile(path.join(root, 'main.mjs'), 'utf8')).toBe('export {}')
  })

  it('never downloads another plugin when a prefix has no stable release', async () => {
    const fetch = vi.fn(async () => Response.json([{ tag_name: 'jira-v1.0.0', assets: [] }, { tag_name: 'github-v2.0.0-beta.1', assets: [] }]))
    vi.stubGlobal('fetch', fetch)
    await expect(stagePlugin({ kind: 'github', repository: 'demo/plugins', tagPrefix: 'github-v' }, root)).rejects.toThrow('还没有可安装')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('uses an explicit tag ahead of its prefix and selects the named ZIP', async () => {
    const archive = pluginZip({ 'main.mjs': 'export {}' })
    const fetch = vi.fn(async (url: string) => url.startsWith('https://api.github.com/')
      ? Response.json({ tag_name: 'github-v1.0.0', assets: ['github.zip', 'jira.zip'].map((name) => ({ name, browser_download_url: `https://github.com/demo/plugins/releases/download/github-v1.0.0/${name}` })) })
      : new Response(new Uint8Array(archive)))
    vi.stubGlobal('fetch', fetch)
    await stagePlugin({ kind: 'github', repository: 'demo/plugins', tag: 'github-v1.0.0', tagPrefix: 'github-v', asset: 'github.zip' }, root)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://api.github.com/repos/demo/plugins/releases/tags/github-v1.0.0', 'https://github.com/demo/plugins/releases/download/github-v1.0.0/github.zip'])
  })

  it('finds a plugin release through paginated release pages when the API is rate limited', async () => {
    const archive = pluginZip({ 'main.mjs': 'export {}' })
    const fetch = vi.fn(async (url: string) => {
      if (url.startsWith('https://api.github.com/')) return new Response('', { status: 429 })
      if (url.endsWith('releases?page=1')) return new Response('<a href="/demo/plugins/releases/tag/jira-v20.0.0">Jira</a><a href="/demo/plugins/releases/tag/github-v2.0.0-beta.1">beta</a><a rel="next" href="?page=2">Next</a>')
      if (url.endsWith('releases?page=2')) return new Response('<a href="/demo/plugins/releases/tag/github-v1.10.0">GitHub</a><a href="/demo/plugins/releases/tag/github-v1.9.0">GitHub</a>')
      if (url.endsWith('expanded_assets/github-v1.10.0')) return new Response('<a href="/demo/plugins/releases/download/github-v1.10.0/plugin.zip">ZIP</a>')
      if (url.endsWith('download/github-v1.10.0/plugin.zip')) return new Response(new Uint8Array(archive))
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    await stagePlugin({ kind: 'github', repository: 'demo/plugins', tagPrefix: 'github-v' }, root)
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('reads the plugin a versioned ZIP name stands for', () => {
    expect(assetStem('antumi-plugin-meegle-0.1.0.zip')).toBe('antumi-plugin-meegle')
    expect(assetStem('tracker-v2.3.4-beta.1.ZIP')).toBe('tracker')
    for (const name of ['plugin.zip', 'plugin-1.2.zip', 'plugin-1.2.3.tgz']) expect(assetStem(name)).toBeNull()
  })

  // A project of several plugins: installing one by its ZIP's name records that name, version and
  // all, and the project's latest release may belong to another plugin (flyhero/antumi#11).
  const meegle = (tag: string, version: string, flags = {}) => ({ tag_name: tag, assets: [{ name: `antumi-plugin-meegle-${version}.zip`, browser_download_url: `https://github.com/demo/plugins/releases/download/${tag}/antumi-plugin-meegle-${version}.zip` }], ...flags })
  const jira = { tag_name: 'jira-v2.0.0', assets: [{ name: 'antumi-plugin-jira-2.0.0.zip', browser_download_url: 'https://github.com/demo/plugins/releases/download/jira-v2.0.0/antumi-plugin-jira-2.0.0.zip' }] }

  it('updates a plugin installed by a versioned ZIP name to its newest stable release, past other plugins', async () => {
    const archive = pluginZip({ 'main.mjs': 'export {}' })
    const fetch = vi.fn(async (url: string) => {
      if (url === 'https://api.github.com/repos/demo/plugins/releases?per_page=100&page=1') return Response.json([
        jira, meegle('meegle-v9.0.0', '9.0.0', { draft: true }), meegle('meegle-v0.2.0-beta.1', '0.2.0-beta.1', { prerelease: true }),
        meegle('meegle-v0.1.1', '0.1.1'), meegle('meegle-v0.1.0', '0.1.0')
      ])
      if (url === 'https://github.com/demo/plugins/releases/download/meegle-v0.1.1/antumi-plugin-meegle-0.1.1.zip') return new Response(new Uint8Array(archive))
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    await stagePlugin({ kind: 'github', repository: 'demo/plugins', asset: 'antumi-plugin-meegle-0.1.0.zip' }, root)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(await readFile(path.join(root, 'main.mjs'), 'utf8')).toBe('export {}')
  })

  it('finds the newest release holding the ZIP on the release pages when the API refuses', async () => {
    const archive = pluginZip({ 'main.mjs': 'export {}' })
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      if (url.startsWith('https://api.github.com/')) return new Response('', { status: 403 })
      if (url === 'https://github.com/demo/plugins/releases?page=1') return new Response('<a href="/demo/plugins/releases/tag/jira-v2.0.0">Jira</a><a href="/demo/plugins/releases/tag/meegle-v0.1.1">Meegle</a><a href="/demo/plugins/releases/tag/meegle-v0.1.0">Meegle</a>')
      if (url.endsWith('expanded_assets/jira-v2.0.0')) return new Response('<a href="/demo/plugins/releases/download/jira-v2.0.0/antumi-plugin-jira-2.0.0.zip">ZIP</a>')
      if (url.endsWith('expanded_assets/meegle-v0.1.1')) return new Response('<a href="/demo/plugins/releases/download/meegle-v0.1.1/antumi-plugin-meegle-0.1.1.zip">ZIP</a>')
      if (url.endsWith('download/meegle-v0.1.1/antumi-plugin-meegle-0.1.1.zip')) return new Response(new Uint8Array(archive))
      throw new Error(`Unexpected request ${url}`)
    })
    await stagePlugin({ kind: 'github', repository: 'demo/plugins', asset: 'antumi-plugin-meegle-0.1.0.zip' }, root)
    expect(calls.slice(1)).toEqual([
      'https://github.com/demo/plugins/releases?page=1', 'https://github.com/demo/plugins/releases/expanded_assets/jira-v2.0.0',
      'https://github.com/demo/plugins/releases/expanded_assets/meegle-v0.1.1', 'https://github.com/demo/plugins/releases/download/meegle-v0.1.1/antumi-plugin-meegle-0.1.1.zip'
    ])
  })

  it('names the ZIP no release holds, and keeps an unversioned name exact on the latest release', async () => {
    vi.stubGlobal('fetch', async () => Response.json([jira]))
    await expect(stagePlugin({ kind: 'github', repository: 'demo/plugins', asset: 'antumi-plugin-meegle-0.1.0.zip' }, root)).rejects.toThrow('没有 antumi-plugin-meegle 的插件 ZIP')
    const fetch = vi.fn(async (_url: string) => Response.json({ tag_name: 'v3', assets: [{ name: 'other.zip', browser_download_url: 'https://github.com/demo/plugin/releases/download/v3/other.zip' }] }))
    vi.stubGlobal('fetch', fetch)
    await expect(stagePlugin({ kind: 'github', repository: 'demo/plugin', asset: 'plugin.zip' }, root)).rejects.toThrow('必须有一个插件 ZIP')
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://api.github.com/repos/demo/plugin/releases/latest'])
  })

  it('says which host could not be reached and why, instead of "fetch failed"', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }) })
    await expect(stagePlugin({ kind: 'github', repository: 'demo/plugin' }, root)).rejects.toThrow('连不上 api.github.com：连接超时。换个网络或开关 VPN 后重试')
  })

  it('reads a package of data alone, with no entry to check', async () => {
    const manifest = await packFixture(root, { extra: { contributes: { skills: [{ path: 'skills/review' }], mcpServers: [{ name: 'docs', main: 'mcp/docs.mjs' }, { name: 'remote', url: 'https://mcp.example.com' }], pets: [{ path: 'pets/cat' }] } } })
    await mkdir(path.join(root, 'mcp'))
    await writeFile(path.join(root, 'mcp/docs.mjs'), 'export {}')
    await mkdir(path.join(root, 'pets/cat'), { recursive: true })
    await expect(readManifest(root, '0.19.6')).resolves.toEqual(manifest)
  })

  it.each<[string, Record<string, unknown>, string]>([
    ['a skill directory without SKILL.md', { skills: [{ path: 'skills/empty' }] }, 'SKILL.md'],
    ['a skill that is a file', { skills: [{ path: 'skills/review/SKILL.md' }] }, 'SKILL.md'],
    ['a skill outside the package', { skills: [{ path: '../skills' }] }, '路径'],
    ['an MCP script that is not JavaScript', { mcpServers: [{ name: 'docs', main: 'skills/review/SKILL.md' }] }, 'JavaScript'],
    ['a missing MCP script', { mcpServers: [{ name: 'docs', main: 'mcp/missing.mjs' }] }, 'JavaScript'],
    ['an MCP script outside the package', { mcpServers: [{ name: 'docs', main: '../docs.mjs' }] }, '路径'],
    ['a missing pet directory', { pets: [{ path: 'pets/gone' }] }, '宠物'],
    ['an absolute pet path', { pets: [{ path: '/tmp' }] }, '路径']
  ])('refuses %s', async (_, contributes, message) => {
    await packFixture(root, { extra: { contributes } })
    await mkdir(path.join(root, 'skills/empty'), { recursive: true })
    await expect(readManifest(root, '0.19.6')).rejects.toThrow(message)
  })

  it('refuses a contribution reached through a link', async () => {
    await packFixture(root, { extra: { contributes: { skills: [{ path: 'linked/review' }] } } })
    await symlink(path.join(root, 'skills'), path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(readManifest(root, '0.19.6')).rejects.toThrow('符号链接')
  })

  it('takes the text files a skill carries and still refuses binaries', async () => {
    const scripts = ['py', 'sh', 'ts', 'yaml', 'yml', 'toml', 'csv', 'xml'].map((extension) => `skills/review/scripts/run.${extension}`)
    await extractPlugin(pluginZip(Object.fromEntries(scripts.map((name) => [name, 'text']))), root)
    expect(await readFile(path.join(root, scripts[0] ?? ''), 'utf8')).toBe('text')
    for (const name of ['skills/review/tool.exe', 'skills/review/lib.so', 'skills/review/lib.dylib', 'skills/review/addon.node', 'skills/review/run.bin']) {
      await expect(extractPlugin(pluginZip({ [name]: 'binary' }), path.join(root, 'binary'))).rejects.toThrow('纯 JS')
    }
  })
})
