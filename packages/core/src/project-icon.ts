import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

// Where projects usually keep the icon a browser tab or app shows, the likeliest first.
const ICON_FILES = [
  'favicon.svg', 'favicon.ico', 'favicon.png',
  'public/favicon.svg', 'public/favicon.ico', 'public/favicon.png',
  'app/favicon.ico', 'app/favicon.png', 'app/icon.svg', 'app/icon.png', 'app/icon.ico',
  'src/favicon.ico', 'src/favicon.svg',
  'src/app/favicon.ico', 'src/app/icon.svg', 'src/app/icon.png',
  'assets/icon.svg', 'assets/icon.png', 'assets/logo.svg', 'assets/logo.png',
  '.idea/icon.svg'
]
// Pages and root layouts that name their icon in a <link rel="icon">.
const ICON_SOURCES = ['index.html', 'public/index.html', 'src/index.html', 'app/root.tsx', 'src/root.tsx', 'app/routes/__root.tsx', 'src/routes/__root.tsx']
const LINK_ICON = /<link\b(?=[^>]*\brel=["'](?:icon|shortcut icon)["'])(?=[^>]*\bhref=["']([^"'?#]+))[^>]*>/i

const TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }
const MAX_ICON_BYTES = 1024 * 1024
const MAX_SOURCE_BYTES = 256 * 1024
// A scaffold's stock icon (create-next-app's favicon.ico) says nothing about which project this is.
const STOCK_ICONS = new Set(['c30c7d42707a47a3f4591831641e50dc'])

const FOUND_TTL_MS = 10 * 60_000
const MISSING_TTL_MS = 60_000
const cache = new Map<string, { at: number; icon: Promise<string | null> }>()

// A file under root, symlinks resolved, or null when it is missing or leads outside.
async function fileWithin(root: string, relative: string): Promise<string | null> {
  const real = await realpath(path.join(root, relative)).catch(() => null)
  if (!real || (real !== root && !real.startsWith(root + path.sep))) return null
  const info = await stat(real).catch(() => null)
  return info?.isFile() ? real : null
}

async function asDataUrl(file: string): Promise<string | null> {
  const type = TYPES[path.extname(file).toLowerCase()]
  const info = await stat(file).catch(() => null)
  if (!type || !info || info.size === 0 || info.size > MAX_ICON_BYTES) return null
  const bytes = await readFile(file).catch(() => null)
  if (!bytes || STOCK_ICONS.has(createHash('md5').update(bytes).digest('hex'))) return null
  return `data:${type};base64,${bytes.toString('base64')}`
}

async function linkedIcon(root: string, source: string): Promise<string | null> {
  const file = await fileWithin(root, source)
  const info = file ? await stat(file).catch(() => null) : null
  if (!file || !info || info.size > MAX_SOURCE_BYTES) return null
  const href = (await readFile(file, 'utf8').catch(() => '')).match(LINK_ICON)?.[1]
  if (!href || /^[a-z]+:/i.test(href)) return null
  const clean = href.replace(/^\/+/, '')
  for (const candidate of [path.join('public', clean), clean]) {
    const found = await fileWithin(root, candidate)
    const icon = found ? await asDataUrl(found) : null
    if (icon) return icon
  }
  return null
}

async function findIcon(folder: string): Promise<string | null> {
  const root = await realpath(folder).catch(() => null)
  if (!root) return null
  for (const relative of ICON_FILES) {
    const file = await fileWithin(root, relative)
    const icon = file ? await asDataUrl(file) : null
    if (icon) return icon
  }
  for (const source of ICON_SOURCES) {
    const icon = await linkedIcon(root, source)
    if (icon) return icon
  }
  return null
}

// The project's own icon as a data URL, or null when it keeps none where projects usually do.
export function projectIcon(folder: string, now = Date.now()): Promise<string | null> {
  const cached = cache.get(folder)
  if (cached && now - cached.at < FOUND_TTL_MS) {
    return cached.icon.then((icon) => icon !== null || now - cached.at < MISSING_TTL_MS ? icon : refresh(folder, now))
  }
  return refresh(folder, now)
}

function refresh(folder: string, now: number): Promise<string | null> {
  const icon = findIcon(folder).catch(() => null)
  cache.set(folder, { at: now, icon })
  return icon
}
