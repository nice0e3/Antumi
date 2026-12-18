import type { CSSProperties } from 'react'
import { getLocale, t } from '../i18n'
import { PALETTES, PALETTE_LABEL, type Palette } from '../palettes'
import { paletteStyle, type PluginPalette } from '../plugin-palettes'
import { refusalText, usePluginLooks } from '../plugin-looks'
import { usePreferences } from '../preferences'

// A palette as a card split down the middle, its light side and its dark side: the canvas, a
// surface on it, the accent and a line of text, drawn in that palette's own tokens. A plugin's
// palette brings them as inline properties, which an element's attribute alone cannot.
function Swatch({ attribute, style }: { attribute: string; style?: CSSProperties }) {
  return (
    <span className="palette-swatch" data-palette={attribute} style={style} aria-hidden="true">
      {(['light', 'dark'] as const).map((scheme) => (
        <span key={scheme} className="palette-swatch-half" data-scheme={scheme}>
          <span className="palette-swatch-card">
            <i className="palette-swatch-dot" />
            <i className="palette-swatch-line" />
          </span>
        </span>
      ))}
    </span>
  )
}

export const pluginPaletteName = (palette: Pick<PluginPalette, 'name' | 'nameEn'>) => (getLocale() === 'en' && palette.nameEn) || palette.name

function choose(palette: Palette | null, pluginPalette: string | null): void {
  usePreferences.setState({ ...(palette ? { palette } : {}), pluginPalette })
}

export function PalettePicker({ labelId }: { labelId: string }) {
  const palette = usePreferences((s) => s.palette)
  const wearing = usePreferences((s) => s.pluginPalette)
  const plugins = usePluginLooks((s) => s.palettes)
  const refused = usePluginLooks((s) => s.refused).filter((each) => each.kind === 'palette')
  return (
    <div className="palette-picker-stack">
    <div className="palette-picker" role="radiogroup" aria-labelledby={labelId}>
      {PALETTES.map((each) => (
        <button
          key={each}
          type="button"
          role="radio"
          aria-checked={wearing === null && each === palette}
          className="palette-option"
          aria-label={`${PALETTE_LABEL[each].name}：${PALETTE_LABEL[each].origin}`}
          title={PALETTE_LABEL[each].origin}
          onClick={() => choose(each, null)}
        >
          <Swatch attribute={each} />
          <span className="palette-name">{PALETTE_LABEL[each].name}</span>
        </button>
      ))}
      {plugins.map((each) => {
        const from = t('PluginLooks.fromPlugin', { name: each.pluginName })
        return (
          <button
            key={each.selection}
            type="button"
            role="radio"
            aria-checked={wearing === each.selection}
            className="palette-option"
            aria-label={`${pluginPaletteName(each)}：${from}`}
            title={from}
            onClick={() => choose(null, each.selection)}
          >
            <Swatch attribute={each.selection} style={paletteStyle(each)} />
            <span className="palette-name">{pluginPaletteName(each)}</span>
            <span className="palette-origin">{each.pluginName}</span>
          </button>
        )
      })}
    </div>
    {refused.map((each) => <p key={`${each.plugin}:${each.path}`} className="settings-note palette-refused" role="status">{t('PluginLooks.refusedPalette', { plugin: each.pluginName, path: each.path, reason: refusalText(each) })}</p>)}
    </div>
  )
}
