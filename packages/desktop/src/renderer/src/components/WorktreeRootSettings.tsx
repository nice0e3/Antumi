import { t } from '../i18n'
import { useState } from 'react'
import { RpcError } from '@antumi/protocol'
import { useCore } from '../core-store'
import { canPickFolder, pickFolder } from '../desktop-bridge'
import { reasonText } from '../labels'
import { SettingsRow } from './SettingsControls'

// Where new worktrees go; those laid out before stay where they are. Hidden against a core that
// would drop the pick without a word. A refusal shows here, by the row, rather than as a toast.
export function WorktreeRootSettings() {
  const rpc = useCore((state) => state.rpc)
  const root = useCore((state) => state.chatSettings?.worktreeRoot)
  const [problem, setProblem] = useState<string | null>(null)
  if (!rpc?.features.includes('worktree-root') || root === undefined) return null
  const set = async (worktreeRoot: string | null) => {
    setProblem(null)
    try {
      useCore.setState({ chatSettings: await rpc.call('system.setChatSettings', { worktreeRoot }) })
    } catch (error) {
      setProblem(error instanceof RpcError && error.reason ? reasonText(error.reason, error.message) : error instanceof Error ? error.message : String(error))
    }
  }
  const browse = async () => {
    const picked = await pickFolder(root ?? rpc.worktreesDefault, t('WorktreeRootSettings.choose'))
    if (picked) await set(picked)
  }
  const shown = root ?? rpc.worktreesDefault
  return <>
    <SettingsRow
      label={t('WorktreeRootSettings.label')}
      description={<>
        {t('WorktreeRootSettings.description')}
        <span className="worktree-root-path mono" title={shown}>
          {shown ?? t('WorktreeRootSettings.default')}{root === null && shown ? t('WorktreeRootSettings.defaultSuffix') : ''}
        </span>
      </>}
      control={() => (
        <span className="worktree-root-actions">
          {canPickFolder() && <button type="button" className="button" onClick={() => void browse()}>{t('WorktreeRootSettings.choose')}</button>}
          {root !== null && <button type="button" className="button" onClick={() => void set(null)}>{t('WorktreeRootSettings.reset')}</button>}
        </span>
      )}
    />
    {problem && <p className="settings-note danger" role="alert">{problem}</p>}
  </>
}
