import { describe, expect, it } from 'vitest'
import { prepareSvgForExport, resolveSvgVars, type ExportPalette } from './diagram-export'
import { renderBoxDiagramSvg } from './markdown-box-diagram'

const palette: ExportPalette = {
  background: 'rgb(1, 2, 3)',
  surface: 'rgb(4, 5, 6)',
  text: 'rgb(7, 8, 9)'
}

describe('resolveSvgVars', () => {
  it('replaces CSS variables with concrete values and keeps fallbacks for unknown tokens', () => {
    const input = '<line stroke="var(--text-3)" fill="var(--text)"/><text fill="var(--missing, red)"/>'
    const tokens: Record<string, string> = { '--text-3': 'rgb(1, 2, 3)', '--text': 'rgb(4, 5, 6)' }
    expect(resolveSvgVars(input, (name) => tokens[name] ?? '')).toBe(
      '<line stroke="rgb(1, 2, 3)" fill="rgb(4, 5, 6)"/><text fill="red"/>'
    )
    expect(resolveSvgVars('<text fill="var(--unknown)"/>', () => '')).toBe('<text fill="var(--unknown)"/>')
  })

  it('leaves no CSS variables in an exported box diagram SVG', () => {
    const diagram = renderBoxDiagramSvg('┌──────────┐\n│ 中文框图 │\n└──────────┘')
    expect(diagram).not.toBeNull()
    expect(diagram!.svg).toContain('var(--text-3)')
    expect(resolveSvgVars(diagram!.svg, () => 'rgb(1, 2, 3)')).not.toContain('var(')
  })
})

describe('prepareSvgForExport', () => {
  it('inserts a background canvas and standalone edge-label styles from the viewBox', () => {
    const input = '<svg id="d" width="1206" height="1076.66" viewBox="4 4 1206 1076.66"><g class="edgeLabel"><rect/></g></svg>'
    const output = prepareSvgForExport(input, palette)
    expect(output).toContain(
      '<svg id="d" width="1206" height="1076.66" viewBox="4 4 1206 1076.66"><rect class="diagram-export-background" x="4" y="4" width="1206" height="1076.66" fill="rgb(1, 2, 3)"/>'
    )
    expect(output).toContain('foreignObject{overflow:visible}')
    expect(output).toContain('.edgeLabel rect{fill:rgb(4, 5, 6) !important;opacity:.96}')
    expect(output).toContain('.edgeLabel span.edgeLabel{background-color:rgb(4, 5, 6) !important;color:rgb(7, 8, 9) !important}')
    expect(output).not.toContain('padding:1px 4px')
  })

  it('uses width and height when no viewBox is present and skips SVGs without a size', () => {
    expect(prepareSvgForExport('<svg width="100" height="50"><g/></svg>', palette)).toContain(
      '<rect class="diagram-export-background" x="0" y="0" width="100" height="50" fill="rgb(1, 2, 3)"/>'
    )
    expect(prepareSvgForExport('<svg><g/></svg>', palette)).toBe('<svg><g/></svg>')
  })
})
