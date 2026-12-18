import { COMMON_PERMISSION_MODES, ChatSettings, resolveDefaultPermissionMode, startModes, type ChatModel } from '@antumi/protocol'
import { askConfirm } from '../confirm-dialog'
import { setChatSettings, useCore } from '../core-store'
import { getLocale, t } from '../i18n'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { globalPermissionModeDescription, globalPermissionModeLabel, modeLabel, modeTone } from './ChatOptionsBar'
import { ChatPicker, type PickerOption } from './ChatPicker'
import { SettingsRow } from './SettingsControls'

// Placeholder model with autoMode enabled so capability-based support checks do not misclassify
// agents whose auto mode depends on the picked model (such as Claude Code).
const AUTO_CAPABLE_MODEL: ChatModel = { id: '', label: '', description: null, efforts: [], isDefault: true, autoMode: true }

async function chooseDefaultPermissionMode(next: NonNullable<ChatSettings['defaultPermissionMode']> | null): Promise<void> {
  if (next === 'bypass' && !await askConfirm({ message: t('SettingsPage.confirmDefaultPermissionBypass'), confirm: t('ChatPlan.allowEverything') })) return
  await setChatSettings({ defaultPermissionMode: next })
}

// Machine-level default permission mode for ordinary new conversations across desktop and mobile.
// Hidden against older cores that do not report the field.
export function DefaultPermissionModeSettings() {
  const chatSettings = useCore((s) => s.chatSettings)
  const environment = useCore((s) => s.environment)
  const installed = useInstalledAgents()
  if (chatSettings?.defaultPermissionMode === undefined) return null
  const current = chatSettings.defaultPermissionMode
  const options: PickerOption[] = [
    { value: '', label: t('SettingsPage.defaultPermissionKeepExisting'), description: t('SettingsPage.defaultPermissionKeepExistingDescription') },
    ...COMMON_PERMISSION_MODES.map((mode) => ({
      value: mode,
      label: globalPermissionModeLabel(mode),
      description: globalPermissionModeDescription(mode)
    }))
  ]
  const fallbacks = current
    ? installed.flatMap((agent) => {
      const runtime = environment?.checks.find((check) => check.tool === agent)?.runtime?.active ?? null
      const offered = startModes(agent, AUTO_CAPABLE_MODEL, runtime)
      const resolved = resolveDefaultPermissionMode(agent, current, offered)
      return resolved.fallback ? [t('SettingsPage.carefulModeOf', { value1: agentLabel(agent), value2: modeLabel(agent, resolved.mode) })] : []
    })
    : []
  const fallbackSummary = fallbacks.length
    ? t('SettingsPage.defaultPermissionFallbackSummary', { value1: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(fallbacks) })
    : ''
  const bypassNotice = current === 'bypass' ? t('SettingsPage.defaultPermissionBypassNotice') : ''
  return (
    <SettingsRow
      label={t('SettingsPage.defaultPermissionMode')}
      description={t('SettingsPage.defaultPermissionModeDescription', { value1: fallbackSummary, value2: bypassNotice })}
      control={() => (
        <ChatPicker
          label={t('SettingsPage.defaultPermissionMode')}
          value={current ?? ''}
          placeholder={t('SettingsPage.defaultPermissionKeepExisting')}
          options={options}
          tone={modeTone(current)}
          size="large"
          placement="below"
          align="end"
          onChange={(value) => {
            if (value === '') {
              void chooseDefaultPermissionMode(null)
              return
            }
            const parsed = ChatSettings.shape.defaultPermissionMode.unwrap().unwrap().safeParse(value)
            if (parsed.success) void chooseDefaultPermissionMode(parsed.data)
          }}
        />
      )}
    />
  )
}
