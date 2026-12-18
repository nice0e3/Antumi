import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal } from '@xterm/xterm'
import { isTransparentTerminalSurface, onThemeChange } from '../appearance'
import { BUNDLED_CODE_FONT, codeFontStack } from '../code-font'
import { usePreferences } from '../preferences'
import { pastedCommand } from '../terminal-commands'
import { showError } from '../core-store'
import { t } from '../i18n'
import { terminalCopyHandler } from './terminal-copy'
import { findLinks, type LinkLine } from './terminal-links'
import { terminalTheme } from './terminal-theme'

// Each session's terminal on screen, so a control outside it can type into it or read what is selected.
const shown = new Map<string, Terminal>()
// Bundled font families already verified loaded, so reopening a terminal never forces a second
// font-flip remeasure and glyph cache wipe.
const verifiedBundledFonts = new Set<string>()

export function registerShownTerminal(sessionId: string, term: Terminal): void {
  shown.set(sessionId, term)
}

export function unregisterShownTerminal(sessionId: string, term: Terminal): void {
  if (shown.get(sessionId) === term) shown.delete(sessionId)
}

// Typed as a paste would be, so a shell with bracketed paste takes every line at its prompt
// before Enter runs them.
export function typeIntoTerminal(sessionId: string, command: string, run: boolean): boolean {
  const term = shown.get(sessionId)
  if (!term) return false
  term.paste(pastedCommand(command, term.modes.bracketedPasteMode))
  if (run) term.input('\r')
  term.focus()
  return true
}

// Resolves once the session's terminal is on screen and its shell has printed something, its prompt
// most likely, so what is typed next lands at that prompt; false if neither comes in time.
export async function terminalReady(sessionId: string, timeoutMs = 3000): Promise<boolean> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const term = shown.get(sessionId)
    const buffer = term?.buffer.active
    if (buffer && (buffer.length > 1 || buffer.cursorX > 0)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return shown.has(sessionId)
}

export function terminalSelection(sessionId: string): string {
  return shown.get(sessionId)?.getSelection() ?? ''
}

export type WebglHandle = {
  active(): boolean
  dispose(): void
}

// Once the first WebGL2 context has compiled xterm's shaders, subsequent activations take ~5 ms;
// the very first one is deferred past first paint so cold opening never waits on shader compile.
let webglWarmed = false

// Activates hardware-accelerated WebGL2 rendering when available and falls back seamlessly to
// xterm's DOM renderer if WebGL2 is unavailable or loses its context.
export function attachWebglRenderer(term: Terminal): WebglHandle {
  // xterm's transparent WebGL glyphs lose contrast at small sizes. The DOM
  // renderer keeps the backdrop visible and renders those glyphs clearly.
  if (term.options.allowTransparency) return { active: () => false, dispose: () => {} }
  let addon: WebglAddon | null = null
  let lossDisposable: { dispose(): void } | null = null
  let disposed = false
  let frameId: number | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  const dispose = () => {
    disposed = true
    if (frameId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId)
      frameId = null
    }
    clearTimeout(timer)
    lossDisposable?.dispose()
    lossDisposable = null
    if (addon) {
      const current = addon
      addon = null
      try { current.dispose() } catch { /* Terminal may already be disposed. */ }
    }
  }

  const activate = () => {
    if (disposed || addon !== null) return
    try {
      const next = new WebglAddon()
      lossDisposable = next.onContextLoss(() => {
        if (addon === next) dispose()
      })
      term.loadAddon(next)
      addon = next
      webglWarmed = true
    } catch {
      dispose()
    }
  }

  if (webglWarmed || typeof requestAnimationFrame !== 'function') {
    activate()
  } else {
    frameId = requestAnimationFrame(() => {
      frameId = null
      if (disposed) return
      timer = setTimeout(() => {
        timer = undefined
        activate()
      }, 0)
    })
  }

  return { active: () => !disposed && (addon !== null || frameId !== null || timer !== undefined), dispose }
}

export function createTerminalInstance(sessionId: string | null) {
  const preferences = usePreferences.getState()
  const term = new Terminal({
    allowTransparency: isTransparentTerminalSurface(),
    fontSize: preferences.terminalFontSize,
    fontFamily: codeFontStack(preferences.codeFontFamily, preferences.codeCjkFontFamily),
    lineHeight: preferences.terminalLineHeight,
    cursorBlink: Boolean(sessionId),
    theme: terminalTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.attachCustomKeyEventHandler(terminalCopyHandler({
    getSelection: () => term.getSelection(),
    writeText: (text) => { void navigator.clipboard.writeText(text).catch(() => showError(t('fileActions.copyFailedTryAgain'))) }
  }))
  // A web address in the text can be clicked: it opens as any link in the app does (the main process hands
  // an http(s) address to the system's browser). An address the terminal wrapped is put back together where
  // the terminal says which lines are wraps; one it does not mark (a Windows terminal need not) is still
  // found whole on the line it starts on, and a sign-in's address is also offered as buttons beside the
  // account, read from what was printed.
  term.registerLinkProvider({
    provideLinks(lineNumber, callback) {
      const buffer = term.buffer.active
      let first = lineNumber - 1
      while (first > 0 && buffer.getLine(first)?.isWrapped) first--
      const lines: LinkLine[] = []
      for (let y = first; y < buffer.length; y++) {
        const line = buffer.getLine(y)
        if (!line || (y > first && !line.isWrapped)) break
        lines.push({ text: line.translateToString(false), wrapped: y > first })
      }
      const links = findLinks(lines).filter((found) => found.startLine + first <= lineNumber - 1 && lineNumber - 1 <= found.endLine + first)
      callback(links.length === 0 ? undefined : links.map((found) => ({
        text: found.url,
        range: { start: { x: found.startCol + 1, y: found.startLine + first + 1 }, end: { x: found.endCol, y: found.endLine + first + 1 } },
        activate: (_event, text) => { window.open(text, '_blank', 'noopener,noreferrer') }
      })))
    }
  })
  return { term, fit }
}

export function followTerminalAppearance({ term, onLayoutChange, onRendererChange }: {
  term: Terminal
  onLayoutChange: () => void
  onRendererChange: () => void
}) {
  const stopTheming = onThemeChange(() => {
    const transparent = isTransparentTerminalSurface()
    const rendererChanged = term.options.allowTransparency !== transparent
    if (rendererChanged) {
      term.options.allowTransparency = transparent
      onRendererChange()
    }
    term.options.theme = terminalTheme()
  })
  let disposed = false

  // Only the bundled webfont loads asynchronously; checking the full fallback stack returns false
  // whenever a platform fallback font is absent, which previously wiped xterm's glyph cache on
  // every terminal open.
  const ensureBundledFont = () => {
    if (typeof document === 'undefined' || !('fonts' in document)) return
    const fontSize = term.options.fontSize ?? 13
    const fontFamily = term.options.fontFamily ?? ''
    if (!fontFamily.includes(BUNDLED_CODE_FONT)) return
    const key = `${fontSize}:${BUNDLED_CODE_FONT}`
    if (verifiedBundledFonts.has(key)) return
    const query = `${fontSize}px "${BUNDLED_CODE_FONT}"`
    if (document.fonts.check(query)) {
      verifiedBundledFonts.add(key)
      return
    }
    void document.fonts.load(query).then((faces) => {
      verifiedBundledFonts.add(key)
      if (disposed || faces.length === 0 || term.options.fontFamily !== fontFamily) return
      term.options.fontFamily = 'monospace'
      term.options.fontFamily = fontFamily
      onLayoutChange()
    }, () => {})
  }

  ensureBundledFont()
  const stopFontSizing = usePreferences.subscribe((next, previous) => {
    if (next.terminalFontSize !== previous.terminalFontSize) term.options.fontSize = next.terminalFontSize
    if (next.terminalLineHeight !== previous.terminalLineHeight) term.options.lineHeight = next.terminalLineHeight
    const fontChanged = next.codeFontFamily !== previous.codeFontFamily || next.codeCjkFontFamily !== previous.codeCjkFontFamily
    if (fontChanged) {
      term.options.fontFamily = codeFontStack(next.codeFontFamily, next.codeCjkFontFamily)
      ensureBundledFont()
    }
    if (next.terminalFontSize !== previous.terminalFontSize || next.terminalLineHeight !== previous.terminalLineHeight || fontChanged) {
      onLayoutChange()
    }
  })
  return () => {
    disposed = true
    stopTheming()
    stopFontSizing()
  }
}
