import { useId, useMemo, type ReactNode, type Ref } from 'react'
import { markdownThemeCss } from '../markdown-theme-css'
import { markdownThemeStyle, resolveMarkdownTheme, type MarkdownThemeChoice } from '../markdown-theme-packs'
import { readingStyle, useReadingStyle, type ReadingPreferences } from '../reading-style'

// Keep the content as direct children for streaming carets and document selectors.
export function MarkdownSurface({ theme, packs, className, children, reading, ref }: {
  theme: string
  packs: readonly MarkdownThemeChoice[]
  className?: string
  children: ReactNode
  reading?: ReadingPreferences
  ref?: Ref<HTMLDivElement>
}) {
  const savedReading = useReadingStyle()
  const { base, pack } = resolveMarkdownTheme(theme, packs)
  const scope = `md-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const css = useMemo(() => pack ? markdownThemeCss(pack.css, scope).css : '', [pack?.css, scope])
  return <>
    {css && <style>{css}</style>}
    <div ref={ref} className={['chat-markdown markdown-content markdown-sheet', className].filter(Boolean).join(' ')} data-md-theme={base} data-md-scope={pack ? scope : undefined} style={{ ...markdownThemeStyle(pack), ...(reading ? readingStyle(reading) : savedReading) }}>
      {children}
    </div>
  </>
}
