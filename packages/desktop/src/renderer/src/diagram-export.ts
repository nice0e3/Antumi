import { tokenColor } from './css-color'

export type ExportPalette = {
  background: string
  surface: string
  text: string
}

// Replaces CSS var(--token) references in an SVG string with concrete values so a downloaded
// file still renders without the app's stylesheet. Unknown tokens keep their original text.
export function resolveSvgVars(svg: string, resolve: (name: string) => string): string {
  return svg.replace(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]*?))?\s*\)/g, (match, name: string, fallback?: string) => {
    const value = resolve(name).trim()
    return value || fallback?.trim() || match
  })
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

// Adds a solid canvas and the app's edge-label/foreignObject rules so a standalone SVG matches
// what the viewer shows instead of painting dark-theme colors on a transparent/white page.
export function prepareSvgForExport(svg: string, palette: ExportPalette): string {
  const open = /<svg\b[^>]*>/i.exec(svg)
  if (!open) return svg
  const openTag = open[0]
  const viewBox = /\bviewBox\s*=\s*["']\s*([-+\d.]+)[\s,]+([-+\d.]+)[\s,]+([-+\d.]+)[\s,]+([-+\d.]+)\s*["']/i.exec(openTag)
  let minX = 0
  let minY = 0
  let width = 0
  let height = 0
  if (viewBox) {
    minX = Number(viewBox[1])
    minY = Number(viewBox[2])
    width = Number(viewBox[3])
    height = Number(viewBox[4])
  } else {
    const w = /\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(openTag)
    const h = /\bheight\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(openTag)
    width = w ? Number(w[1]) : 0
    height = h ? Number(h[1]) : 0
  }
  if (!(width > 0) || !(height > 0)) return svg

  const background = escapeXmlAttr(palette.background)
  const surface = palette.surface.trim()
  const text = palette.text.trim()
  const decoration = [
    `<rect class="diagram-export-background" x="${formatNumber(minX)}" y="${formatNumber(minY)}" width="${formatNumber(width)}" height="${formatNumber(height)}" fill="${background}"/>`,
    `<style>foreignObject{overflow:visible}.edgeLabel rect{fill:${surface} !important;opacity:.96}.edgeLabel .labelBkg,.edgeLabel span.edgeLabel{background-color:${surface} !important;color:${text} !important}</style>`
  ].join('')
  const at = open.index + openTag.length
  return svg.slice(0, at) + decoration + svg.slice(at)
}

function resolveToken(name: string): string {
  if (!getComputedStyle(document.documentElement).getPropertyValue(name).trim()) return ''
  if (name === '--mono') {
    const probe = document.createElement('span')
    probe.style.fontFamily = `var(${name})`
    document.documentElement.append(probe)
    const font = getComputedStyle(probe).fontFamily
    probe.remove()
    return font.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  }
  return tokenColor(name)
}

export function exportableSvg(svg: string): string {
  const resolved = resolveSvgVars(svg, resolveToken)
  return prepareSvgForExport(resolved, {
    background: tokenColor('--bg'),
    surface: tokenColor('--surface'),
    text: tokenColor('--text')
  })
}
