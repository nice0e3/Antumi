import { useId, useState } from 'react'
import { CLAUDE_AUTO_COMPACT_MAX, CLAUDE_AUTO_COMPACT_MIN, type ChatSettings } from '@antumi/protocol'
import { setChatSettings, useCore } from '../core-store'
import { t } from '../i18n'
import { SettingsRow, Toggle } from './SettingsControls'

function WindowInput({ tokens }: { tokens: number | null }) {
  const id = useId()
  const saved = tokens === null ? '' : String(tokens)
  const [draft, setDraft] = useState(saved)
  const [saving, setSaving] = useState(false)
  return (
    <form className="agent-install-actions" onSubmit={async (event) => {
      event.preventDefault()
      if (saving || draft === saved) return
      setSaving(true)
      try {
        await setChatSettings({ claudeAutoCompactWindow: draft === '' ? null : Number(draft) })
      } finally {
        setSaving(false)
      }
    }}>
      <label className="settings-number">
        <span>{t('ClaudeAutoCompactSettings.window')}</span>
        <input className="input" type="number" min={CLAUDE_AUTO_COMPACT_MIN} max={CLAUDE_AUTO_COMPACT_MAX}
          step={1} placeholder="200000" aria-describedby={id} disabled={saving} value={draft}
          onChange={(event) => setDraft(event.target.value)} />
        <span>tokens</span>
      </label>
      <button type="submit" className="button" disabled={saving || draft === saved}>{t('ChatCommandSettings.save', { value1: '' })}</button>
      <p className="settings-row-description" id={id}>{t('ClaudeAutoCompactSettings.description')}</p>
    </form>
  )
}

// Claude Code's own part of its runtime settings dialog; an older core offers neither field.
export function claudeRuntimeShown(settings: ChatSettings): boolean {
  return settings.claudeAutoCompactWindow !== undefined || settings.userBrowser !== undefined
}

export function ClaudeRuntimeFields() {
  const tokens = useCore((state) => state.chatSettings?.claudeAutoCompactWindow)
  const userBrowser = useCore((state) => state.chatSettings?.userBrowser)
  return <>
    {tokens !== undefined && <WindowInput key={tokens} tokens={tokens} />}
    {userBrowser !== undefined && (
      <SettingsRow
        label={t('SettingsPage.letClaudeCodeUseYourChrome')}
        description={t('SettingsPage.useTheClaudeInChromeExtensionToOpen')}
        control={(labelId) => (
          <Toggle labelId={labelId} checked={userBrowser} onChange={(next) => void setChatSettings({ userBrowser: next })} />
        )}
      />
    )}
  </>
}
