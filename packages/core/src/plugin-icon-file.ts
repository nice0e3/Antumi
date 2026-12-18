import { readFile } from 'node:fs/promises'
import { MAX_PLUGIN_ICON_BYTES, type PluginIconImage } from '@antumi/protocol'
import { packageEntry, packagePath } from './plugin-package-path'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// The logo a manifest's icon names, checked and as the data URL clients draw. Throws why it is
// refused, which makes the package invalid as any other bad file in it does.
export async function readIconFile(root: string, relative: string): Promise<PluginIconImage> {
  const label = `插件图标 ${relative}`
  const info = await packageEntry(root, relative)
  if (!info?.isFile()) throw new Error(`找不到${label}`)
  if (info.size > MAX_PLUGIN_ICON_BYTES) throw new Error(`${label} 超过 ${MAX_PLUGIN_ICON_BYTES / 1024} KiB`)
  const data = await readFile(packagePath(root, relative))
  if (data.length > MAX_PLUGIN_ICON_BYTES) throw new Error(`${label} 超过 ${MAX_PLUGIN_ICON_BYTES / 1024} KiB`)
  const png = relative.endsWith('.png')
  const problem = png ? pngProblem(data) : svgProblem(data)
  if (problem) throw new Error(`${label}${problem}`)
  return { data: `data:image/${png ? 'png' : 'svg+xml'};base64,${data.toString('base64')}` }
}

export function pngProblem(data: Buffer): string | null {
  return data.subarray(0, 8).equals(PNG_SIGNATURE) ? null : ' 不是 PNG 图片（内容与扩展名不符）'
}

// These rules are the market scan's (flyhero/antumi-plugins, market/manifest-contract.mjs), so the
// app and the market take exactly the same files: change both together. Strict on purpose, read over
// the whole text (inside <desc> or <title> too). Drawn in an <img> an SVG could run nothing and fetch
// nothing anyway; this holds the file to that on its own, wherever it is shown.
const FRAGMENT = /^#[A-Za-z_][\w.:-]*$/
const SVG_REFUSED: readonly [RegExp, string][] = [
  [/<!(?:ENTITY|DOCTYPE)/i, ' 不能含 DOCTYPE 或实体声明'],
  [/<(?:[\w.-]+:)?script\b/i, ' 不能含 <script>'],
  [/foreignObject/i, ' 不能含 foreignObject'],
  [/<(?:[\w.-]+:)?image\b/i, ' 不能含 <image>'],
  [/(?:^|[\s"'/;])on[\w.:-]*\s*=/i, ' 不能含 on… 事件属性'],
  // CSS that fetches, or an escape that would hide a url( from the check below.
  [/@import/i, ' 不能含 CSS @import'],
  [/\\/, ' 不能含反斜杠（CSS 转义可能藏起要加载的地址）']
]

export function svgProblem(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) return ' 是 PNG 图片（内容与扩展名不符）'
  let text: string
  // The decoder drops a leading BOM.
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { return ' 不是 UTF-8 文本的 SVG' }
  if (text.includes('\0')) return ' 不是文本的 SVG'
  for (const [pattern, problem] of SVG_REFUSED) if (pattern.test(text)) return problem
  for (const match of text.matchAll(/(?:^|[\s"'/])((?:[\w.-]+:)?href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*))/gi)) {
    if (!FRAGMENT.test((match[2] ?? match[3] ?? match[4] ?? '').trim())) return ` 的 ${match[1] ?? 'href'} 只能指向文件内的 #id`
  }
  for (const match of text.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))/gi)) {
    if (!FRAGMENT.test((match[1] ?? match[2] ?? match[3] ?? '').trim())) return ' 的 url() 只能指向文件内的 #id'
  }
  // After an XML declaration, comments and white space, the first element is <svg.
  let rest = text.replace(/^\s*<\?xml\s[\s\S]*?\?>/, '')
  for (let before = ''; before !== rest;) {
    before = rest
    rest = rest.replace(/^\s+/, '').replace(/^<!--[\s\S]*?-->/, '')
  }
  return /^<svg[\s/>]/.test(rest) ? null : ' 不是以 <svg> 为根元素的 SVG'
}
