import { mkdir, readdir, readFile, lstat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fromBuffer } from 'yauzl'
import { prerelease, rcompare, satisfies, valid, validRange } from 'semver'
import { createHash } from 'node:crypto'
import { PLUGIN_MARKET_INDEX_URL, PluginManifest, type PluginIconImage, type PluginInstallSource } from '@antumi/protocol'
import { z } from 'zod'
import { networkFailure } from './network-failure'
import { pluginEnvironment } from './plugin-process'
import { packageEntry, packagePath } from './plugin-package-path'
import { checkStyleFiles } from './plugin-style-files'
import { readIconFile } from './plugin-icon-file'

export { packagePath }

const MAX_BYTES = 32 * 1024 * 1024
const MAX_FILES = 2048

// Text and images only. Skills carry the scripts and data an agent reads or runs (py, sh, ts, yaml,
// toml, csv, xml), all plain text written without an executable bit; pets are json and webp.
function allowedFile(name: string): boolean {
  return /\.(?:m?js|cjs|json|md|txt|map|html|css|svg|png|jpe?g|webp|gif|py|sh|ts|ya?ml|toml|csv|xml)$/i.test(name) || /^(?:LICENSE|NOTICE)$/i.test(path.basename(name))
}

export async function readManifest(root: string, antumiVersion: string): Promise<PluginManifest> {
  return (await readPluginPackage(root, antumiVersion)).manifest
}

// The manifest checked against the package's files, with the logo its icon names as clients draw it.
export type PluginPackage = { manifest: PluginManifest; icon?: PluginIconImage }

export async function readPluginPackage(root: string, antumiVersion: string): Promise<PluginPackage> {
  const file = path.join(root, 'manifest.json')
  const info = await lstat(file)
  if (!info.isFile() || info.size > 128 * 1024) throw new Error('插件 manifest 无效或过大')
  const raw: unknown = JSON.parse(await readFile(file, 'utf8'))
  const engines = z.object({ engines: z.object({ antumi: z.string() }) }).parse(raw).engines
  // Beta hosts share the contract with stable releases.
  if (!validRange(engines.antumi) || !satisfies(antumiVersion, engines.antumi, { includePrerelease: true })) throw new Error('插件版本无效或不兼容当前 Antumi')
  const manifest = PluginManifest.parse(raw)
  if (!valid(manifest.version)) throw new Error('插件版本无效或不兼容当前 Antumi')
  if (new Set(manifest.contributes.sources.map((source) => source.id)).size !== manifest.contributes.sources.length) throw new Error('插件重复声明了来源')
  for (const source of manifest.contributes.sources) {
    if (new Set(source.settings.map((field) => field.key)).size !== source.settings.length) throw new Error('插件重复声明了设置字段')
  }
  if (new Set(manifest.contributes.pages.map((page) => page.id)).size !== manifest.contributes.pages.length) throw new Error('插件重复声明了页面')
  // A frame view's entry is held to a page's rules: its directory is what the frame is served.
  const framed = [...manifest.contributes.pages, ...(manifest.contributes.views ?? []).flatMap((view) => view.entry ? [{ entry: view.entry }] : [])]
  for (const page of framed) {
    const entry = packagePath(root, page.entry)
    if (!page.entry.endsWith('.html') || !page.entry.includes('/')) throw new Error('插件页面入口必须是子目录中的 HTML')
    // Everything in the entry's directory goes to the page, and the backend is not the page's to read.
    if (manifest.entry?.main.startsWith(`${path.posix.dirname(page.entry)}/`)) throw new Error('插件页面的目录不能包含插件入口')
    if (!(await packageEntry(root, page.entry))?.isFile()) throw new Error('找不到插件页面入口')
    if (!(await lstat(entry)).isFile()) throw new Error('找不到插件页面入口')
  }
  const { skills = [], mcpServers = [], pets = [] } = manifest.contributes
  for (const skill of skills) {
    if (!(await packageEntry(root, skill.path))?.isDirectory() || !(await packageEntry(root, `${skill.path}/SKILL.md`))?.isFile()) throw new Error(`插件技能目录 ${skill.path} 里没有 SKILL.md`)
  }
  for (const server of mcpServers) {
    if (!('main' in server)) continue
    if (!/\.(?:mjs|cjs|js)$/.test(server.main) || !(await packageEntry(root, server.main))?.isFile()) throw new Error(`插件 MCP 服务 ${server.name} 的入口必须是包里的 JavaScript 文件`)
  }
  for (const pet of pets) {
    if (!(await packageEntry(root, pet.path))?.isDirectory()) throw new Error(`找不到插件宠物目录 ${pet.path}`)
  }
  await checkStyleFiles(root, manifest.contributes)
  const icon = manifest.icon?.file !== undefined ? await readIconFile(root, manifest.icon.file) : undefined
  pluginEnvironment(manifest.env, {})
  if (manifest.entry) {
    if (!/\.(?:mjs|cjs|js)$/.test(manifest.entry.main)) throw new Error('插件入口必须是 JavaScript')
    const main = packagePath(root, manifest.entry.main)
    if (!(await lstat(main)).isFile()) throw new Error('找不到插件入口')
  }
  return { manifest, ...(icon ? { icon } : {}) }
}

export async function copyPlugin(from: string, to: string): Promise<void> {
  let bytes = 0
  let count = 0
  const seen = new Set<string>()
  const walk = async (folder: string, prefix: string) => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const name = `${prefix}${entry.name}`
      if (++count > MAX_FILES || seen.has(name.toLowerCase())) throw new Error('插件文件过多或重名')
      seen.add(name.toLowerCase())
      const target = packagePath(to, name)
      const source = path.join(folder, entry.name)
      const info = await lstat(source)
      if (info.isDirectory()) {
        await mkdir(target, { recursive: true, mode: 0o700 })
        await walk(source, `${name}/`)
      } else if (info.isFile() && allowedFile(name)) {
        bytes += info.size
        if (bytes > MAX_BYTES) throw new Error('插件包过大')
        const data = await readFile(source)
        if (data.length !== info.size) throw new Error('复制时插件文件发生改变，请重试')
        await writeFile(target, data, { flag: 'wx', mode: 0o600 })
      } else throw new Error('插件仅支持纯 JS 包，不接受符号链接或二进制文件')
    }
  }
  if (!(await lstat(from)).isDirectory()) throw new Error('插件目录无效')
  await walk(from, '')
}

export async function extractPlugin(data: Buffer, root: string): Promise<void> {
  if (data.length > MAX_BYTES) throw new Error('插件压缩包过大')
  await new Promise<void>((resolve, reject) => {
    fromBuffer(data, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error || !zip) { reject(error ?? new Error('ZIP 无效')); return }
      let total = 0
      let count = 0
      const seen = new Set<string>()
      const fail = (error: unknown) => { zip.close(); reject(error) }
      zip.on('error', fail)
      zip.on('end', resolve)
      zip.on('entry', (entry) => {
        void (async () => {
          if (++count > MAX_FILES) throw new Error('插件文件过多')
          const name = entry.fileName.replace(/\/$/, '')
          const target = packagePath(root, name)
          const mode = (entry.externalFileAttributes >>> 16) & 0o170000
          if (mode && mode !== 0o100000 && mode !== 0o040000) throw new Error('ZIP 不允许符号链接或特殊文件')
          if (seen.has(name.toLowerCase())) throw new Error('ZIP 包含重名文件')
          seen.add(name.toLowerCase())
          if (entry.fileName.endsWith('/')) await mkdir(target, { recursive: true, mode: 0o700 })
          else {
            if (!allowedFile(name)) throw new Error('插件仅支持纯 JS 包')
            total += entry.uncompressedSize
            if (total > MAX_BYTES) throw new Error('插件解压后过大')
            await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
            const contents = await new Promise<Buffer>((done, failed) => {
              zip.openReadStream(entry, (error, stream) => {
                if (error || !stream) { failed(error ?? new Error('ZIP 读取失败')); return }
                const chunks: Buffer[] = []
                let size = 0
                stream.on('data', (chunk: Buffer) => {
                  size += chunk.length
                  if (size > entry.uncompressedSize || size > MAX_BYTES) stream.destroy(new Error('ZIP 文件过大'))
                  else chunks.push(chunk)
                })
                stream.on('error', failed)
                stream.on('end', () => done(Buffer.concat(chunks)))
              })
            })
            await writeFile(target, contents, { flag: 'wx', mode: 0o600 })
          }
          zip.readEntry()
        })().catch(fail)
      })
      zip.readEntry()
    })
  })
}

const Release = z.object({ tag_name: z.string(), draft: z.boolean().optional(), prerelease: z.boolean().optional(), assets: z.array(z.object({ name: z.string(), browser_download_url: z.string().url() })) })
type Release = z.infer<typeof Release>
type GitHubSource = Extract<PluginInstallSource, { kind: 'github' }>
const NO_RELEASE = '该仓库还没有可安装的 GitHub Release，请在发布 ZIP 后重试'
const RELEASE_PAGE_LIMIT = 10

function releaseVersion(tag: string, prefix: string): string | null {
  if (!tag.startsWith(prefix)) return null
  const version = valid(tag.slice(prefix.length))
  return version && !prerelease(version) ? version : null
}

async function prefixedRelease(source: GitHubSource, prefix: string): Promise<Release> {
  const found: { version: string; release: Release }[] = []
  for (let page = 1; page <= RELEASE_PAGE_LIMIT; page++) {
    const url = `https://api.github.com/repos/${source.repository}/releases?per_page=100&page=${page}`
    const response = await request(url, { headers: { Accept: 'application/vnd.github+json' } })
    if (response.status === 403 || response.status === 429) return prefixedReleaseFromSite(source, prefix)
    if (response.status === 404) throw new Error(NO_RELEASE)
    const releases = z.array(Release).parse(JSON.parse((await read(url, response)).toString('utf8')))
    for (const release of releases) {
      const version = releaseVersion(release.tag_name, prefix)
      if (version && !release.draft && !release.prerelease) found.push({ version, release })
    }
    if (releases.length < 100) {
      const latest = found.sort((a, b) => rcompare(a.version, b.version))[0]
      if (!latest) throw new Error(NO_RELEASE)
      return latest.release
    }
  }
  throw new Error('仓库发布记录过多，请指定插件的 Release 标签')
}

async function prefixedReleaseFromSite(source: GitHubSource, prefix: string): Promise<Release> {
  const found = new Map<string, string>()
  for (let page = 1; page <= RELEASE_PAGE_LIMIT; page++) {
    const url = `https://github.com/${source.repository}/releases?page=${page}`
    const response = await request(url)
    if (response.status === 404) throw new Error(NO_RELEASE)
    const html = (await read(url, response)).toString('utf8')
    const tagPath = `/${source.repository}/releases/tag/`
    for (const match of html.matchAll(/href="([^"]+)"/g)) {
      const href = match[1]
      if (!href?.startsWith(tagPath)) continue
      const tag = decodeURIComponent(href.slice(tagPath.length))
      const version = releaseVersion(tag, prefix)
      if (version) found.set(tag, version)
    }
    if (!/<a\b[^>]*\brel="next"[^>]*>/i.test(html)) {
      const latest = [...found].sort((a, b) => rcompare(a[1], b[1]))[0]
      if (!latest) throw new Error(NO_RELEASE)
      return releaseFromSite({ ...source, tag: latest[0] })
    }
  }
  throw new Error('仓库发布记录过多，请指定插件的 Release 标签')
}

async function request(url: string, init: RequestInit = {}, timeout = 60_000): Promise<Response> {
  try {
    return await fetch(url, { ...init, headers: { 'User-Agent': 'Antumi', ...init.headers }, signal: AbortSignal.timeout(timeout) })
  } catch (error) {
    throw networkFailure(url, error)
  }
}

async function read(url: string, response: Response, limit = MAX_BYTES): Promise<Buffer> {
  if (!response.ok) throw new Error(`下载插件失败：HTTP ${response.status}`)
  if (Number(response.headers.get('content-length')) > limit) throw new Error('插件下载过大')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.length
      if (size > limit) break
      chunks.push(chunk)
    }
  } catch (error) {
    throw networkFailure(url, error)
  }
  if (size > limit) throw new Error('插件下载过大')
  return Buffer.concat(chunks)
}

// A ZIP named for its version (name-1.2.0.zip) is the same plugin as the next release's name-1.3.0.zip.
export function assetStem(name: string): string | null {
  return /^(.+)-v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.zip$/i.exec(name)?.[1] ?? null
}

function assetVersion(name: string, stem: string): string | null {
  if (!/\.zip$/i.test(name) || !name.toLowerCase().startsWith(`${stem.toLowerCase()}-`)) return null
  const version = valid(name.slice(stem.length + 1).replace(/\.zip$/i, '').replace(/^v/i, ''))
  return version && !prerelease(version) ? version : null
}

const assetVersions = (release: Release, stem: string) => release.assets.flatMap((asset) => assetVersion(asset.name, stem) ?? [])

// Installed from a project by its ZIP's name: the release holding the highest version of that ZIP,
// which in a project of several plugins need not be the project's latest.
async function releaseWithAsset(source: GitHubSource, stem: string): Promise<Release> {
  const found: { version: string; release: Release }[] = []
  for (let page = 1; page <= RELEASE_PAGE_LIMIT; page++) {
    const url = `https://api.github.com/repos/${source.repository}/releases?per_page=100&page=${page}`
    const response = await request(url, { headers: { Accept: 'application/vnd.github+json' } })
    if (response.status === 403 || response.status === 429) return releaseWithAssetFromSite(source, stem)
    if (response.status === 404) throw new Error(NO_RELEASE)
    const releases = z.array(Release).parse(JSON.parse((await read(url, response)).toString('utf8')))
    for (const release of releases) {
      if (release.draft || release.prerelease) continue
      for (const version of assetVersions(release, stem)) found.push({ version, release })
    }
    if (releases.length < 100) {
      const latest = found.sort((a, b) => rcompare(a.version, b.version))[0]
      if (!latest) throw new Error(`仓库的 Release 里没有 ${stem} 的插件 ZIP`)
      return latest.release
    }
  }
  throw new Error('仓库发布记录过多，请指定插件的 Release 标签')
}

// The pages list releases newest first; the first whose assets hold the ZIP is the one to install.
async function releaseWithAssetFromSite(source: GitHubSource, stem: string): Promise<Release> {
  const tagPath = `/${source.repository}/releases/tag/`
  let checked = 0
  for (let page = 1; page <= RELEASE_PAGE_LIMIT; page++) {
    const url = `https://github.com/${source.repository}/releases?page=${page}`
    const response = await request(url)
    if (response.status === 404) throw new Error(NO_RELEASE)
    const html = (await read(url, response)).toString('utf8')
    const tags = [...new Set([...html.matchAll(/href="([^"]+)"/g)].flatMap((match) => match[1]?.startsWith(tagPath) ? [decodeURIComponent(match[1].slice(tagPath.length))] : []))]
    for (const tag of tags) {
      if (++checked > 20) throw new Error(`仓库最近 20 个 Release 里没有 ${stem} 的插件 ZIP`)
      const release = await releaseFromSite({ ...source, tag })
      if (assetVersions(release, stem).length) return release
    }
    if (!/<a\b[^>]*\brel="next"[^>]*>/i.test(html)) break
  }
  throw new Error(`仓库的 Release 里没有 ${stem} 的插件 ZIP`)
}

async function releaseOf(source: GitHubSource): Promise<Release> {
  if (!source.tag && source.tagPrefix) return prefixedRelease(source, source.tagPrefix)
  const stem = !source.tag && source.asset ? assetStem(source.asset) : null
  if (stem) return releaseWithAsset(source, stem)
  const endpoint = source.tag ? `tags/${encodeURIComponent(source.tag)}` : 'latest'
  const url = `https://api.github.com/repos/${source.repository}/releases/${endpoint}`
  const response = await request(url, { headers: { Accept: 'application/vnd.github+json' } })
  // The API allows 60 requests an hour per address, which a VPN shared by many soon spends; the
  // site's release pages are not counted against it.
  if (response.status === 403 || response.status === 429) return releaseFromSite(source)
  if (response.status === 404) throw new Error(NO_RELEASE)
  return Release.parse(JSON.parse((await read(url, response)).toString('utf8')))
}

// The release as its pages show it: latest answers with a redirect to its tag, and the tag's asset
// list links each download.
async function releaseFromSite(source: GitHubSource): Promise<Release> {
  let tag = source.tag
  if (!tag) {
    const latest = await request(`https://github.com/${source.repository}/releases/latest`, { redirect: 'manual' })
    await latest.body?.cancel()
    const location = latest.headers.get('location')
    const named = location ? /\/releases\/tag\/([^/?#]+)$/.exec(new URL(location, 'https://github.com').pathname)?.[1] : undefined
    if (!named) throw new Error(NO_RELEASE)
    tag = decodeURIComponent(named)
  }
  const url = `https://github.com/${source.repository}/releases/expanded_assets/${encodeURIComponent(tag)}`
  const response = await request(url)
  if (response.status === 404) throw new Error(NO_RELEASE)
  const prefix = `/${source.repository}/releases/download/`.toLowerCase()
  const links = new Set([...(await read(url, response)).toString('utf8').matchAll(/href="([^"]+)"/g)].flatMap((match) => match[1]?.toLowerCase().startsWith(prefix) ? [match[1]] : []))
  return { tag_name: tag, assets: [...links].map((href) => ({ name: decodeURIComponent(href.slice(href.lastIndexOf('/') + 1)), browser_download_url: `https://github.com${href}` })) }
}

// ZIP packages on the latest stable release. A project with several asks the user which one to install.
export async function githubPluginPackages(repository: string): Promise<{ tag: string, packages: string[] }> {
  const release = await releaseOf({ kind: 'github', repository })
  const packages = release.assets.filter((asset) => /\.zip$/i.test(asset.name)).map((asset) => asset.name)
  if (packages.length === 0) throw new Error('Release 必须有一个插件 ZIP')
  return { tag: release.tag_name, packages }
}

// The ZIP's sha256, null for a folder, so an install can be held to the package that was inspected.
export async function stagePlugin(source: PluginInstallSource, target: string): Promise<{ sha256: string | null }> {
  if (source.kind === 'local') {
    const info = await lstat(source.path)
    if (info.isDirectory()) {
      await copyPlugin(source.path, target)
      return { sha256: null }
    }
    if (!info.isFile() || info.size > MAX_BYTES || !/\.zip$/i.test(source.path)) throw new Error('请选择插件目录或 ZIP 文件')
    return extractHashed(await readFile(source.path), target)
  }
  const release = await releaseOf(source)
  const stem = source.asset ? assetStem(source.asset) : null
  const named = release.assets.filter((asset) => asset.name === source.asset)
  const assets = !source.asset ? release.assets.filter((asset) => /\.zip$/i.test(asset.name))
    : named.length || !stem ? named : release.assets.filter((asset) => assetVersion(asset.name, stem))
  if (assets.length !== 1 || !assets[0]) throw new Error('Release 必须有一个插件 ZIP，或指定附件名称')
  const asset = assets[0]
  const url = new URL(asset.browser_download_url)
  if (url.protocol !== 'https:' || url.host !== 'github.com' || !url.pathname.toLowerCase().startsWith(`/${source.repository}/releases/download/`.toLowerCase())) throw new Error('Release 下载地址不属于指定仓库')
  return extractHashed(await read(url.href, await request(url.href)), target)
}

async function extractHashed(data: Buffer, target: string): Promise<{ sha256: string }> {
  await extractPlugin(data, target)
  return { sha256: createHash('sha256').update(data).digest('hex') }
}

// The exact ZIP the market's index pins, refused before anything is extracted unless its bytes are
// the ones that were scanned.
export async function stagePinnedPlugin(release: { repository: string; tag: string; asset: string; sha256: string }, target: string): Promise<void> {
  const url = `https://github.com/${release.repository}/releases/download/${release.tag.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(release.asset)}`
  const data = await read(url, await request(url))
  if (createHash('sha256').update(data).digest('hex') !== release.sha256) throw new Error('下载的插件包与插件市场记录的不一致，已拒绝安装')
  await extractPlugin(data, target)
}

const MAX_INDEX_BYTES = 1024 * 1024
// unchanged: the server confirmed the copy named by etag. Redirects are refused, so the index comes
// from raw.githubusercontent.com and nowhere else.
export async function fetchMarketIndex(etag: string | null): Promise<{ unchanged: true } | { unchanged: false; body: unknown; etag: string | null }> {
  const response = await request(PLUGIN_MARKET_INDEX_URL, { redirect: 'manual', headers: { Accept: 'application/json', ...(etag ? { 'If-None-Match': etag } : {}) } }, 20_000)
  if (response.status === 304 && etag) {
    await response.body?.cancel()
    return { unchanged: true }
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    throw new Error('插件市场索引的地址发生了跳转，已拒绝')
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`获取插件市场索引失败：HTTP ${response.status}`)
  }
  const body: unknown = JSON.parse((await read(PLUGIN_MARKET_INDEX_URL, response, MAX_INDEX_BYTES)).toString('utf8'))
  return { unchanged: false, body, etag: response.headers.get('etag') }
}
