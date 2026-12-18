import { useId } from 'react'
import { t } from '../i18n'
import { MARKDOWN_THEMES, MARKDOWN_THEME_LABEL } from '../markdown-themes'
import { setPreference, usePreferences } from '../preferences'
import { useMarkdownThemePacks } from '../markdown-theme-choices'
import { CheckIcon } from './icons'
import { resolveMarkdownTheme, markdownThemeStyle, markdownThemeSelection } from '../markdown-theme-packs'

export function MarkdownThemePicker({ compact = false }: { compact?: boolean }) {
  const name = useId()
  const theme = usePreferences((state) => state.markdownTheme)
  const packs = useMarkdownThemePacks()
  const selected = resolveMarkdownTheme(theme, packs)
  const own = packs.filter((each) => !each.plugin)
  const fromPlugins = packs.filter((each) => each.plugin)
  if (compact) return <select className="input markdown-theme-select" aria-label={t('MarkdownTheme.title')} value={selected.pack ? theme : selected.base} onChange={(event) => {
    const next = event.target.value
    if (MARKDOWN_THEMES.some((each) => each === next) || packs.some((each) => markdownThemeSelection(each) === next)) setPreference('markdownTheme', next)
  }}>
    {MARKDOWN_THEMES.map((each) => <option key={each} value={each}>{MARKDOWN_THEME_LABEL[each].name}</option>)}
    {own.length > 0 && <optgroup label={t('MarkdownTheme.library')}>{own.map((each) => <option key={each.id} value={markdownThemeSelection(each)}>{each.name}</option>)}</optgroup>}
    {fromPlugins.length > 0 && <optgroup label={t('PluginLooks.pluginThemes')}>{fromPlugins.map((each) => <option key={`${each.plugin?.id}:${each.id}`} value={markdownThemeSelection(each)}>{each.name}</option>)}</optgroup>}
  </select>

  return <fieldset className="markdown-theme-picker">
    <legend>{t('MarkdownTheme.title')}</legend>
    <p className="muted">{t('MarkdownTheme.description')}</p>
    <div className="markdown-theme-grid">
      {MARKDOWN_THEMES.map((each) => <label key={each} className="markdown-theme-option" title={MARKDOWN_THEME_LABEL[each].description}>
        <input type="radio" name={name} value={each} aria-label={MARKDOWN_THEME_LABEL[each].name} aria-description={MARKDOWN_THEME_LABEL[each].description} checked={!selected.pack && each === selected.base} onChange={() => setPreference('markdownTheme', each)} />
        <span className="markdown-theme-swatch markdown-sheet" data-md-theme={each} aria-hidden="true"><i /><i /><i /></span>
        <span><strong>{MARKDOWN_THEME_LABEL[each].name}</strong></span>
        <CheckIcon />
      </label>)}
    </div>
    <p className="markdown-theme-description muted" role="status">{selected.pack?.description || MARKDOWN_THEME_LABEL[selected.base].description}</p>
    {packs.map((each) => <label key={`${each.plugin?.id ?? ''}:${each.id}`} className="markdown-theme-option">
      <input type="radio" name={name} value={markdownThemeSelection(each)} checked={selected.pack === each} onChange={() => setPreference('markdownTheme', markdownThemeSelection(each))} />
      <span className="markdown-theme-swatch markdown-sheet" data-md-theme={each.base} style={markdownThemeStyle(each)} aria-hidden="true"><i /><i /><i /></span>
      <span><strong>{each.name}</strong><span>{each.plugin ? t('PluginLooks.fromPlugin', { name: each.plugin.name }) : each.description || each.author || t('MarkdownTheme.custom')}</span></span><CheckIcon />
    </label>)}
  </fieldset>
}
