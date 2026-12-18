import { useState } from 'react'
import type { SshStartupProgress, SshStartupStage } from '../../../shared/backend-location'
import { setSettingsOpen } from '../core-store'
import { localized, t } from '../i18n'
import { useNow } from '../usage-format'
import { problemContent } from './BackendLocationSettings'
import { CheckIcon, CloseIcon } from './icons'
import { Popover } from './Popover'

const STAGE_LABEL: Record<SshStartupStage, string> = localized(() => ({
  probe: t('SshConnection.probe'),
  node: t('SshConnection.node'),
  'managed-node': t('SshConnection.managedNode'),
  'local-node': t('SshConnection.localNode'),
  'send-node': t('SshConnection.sendNode'),
  backend: t('SshConnection.backend'),
  install: t('SshConnection.install'),
  core: t('SshConnection.core'),
  tunnel: t('SshConnection.tunnel'),
  connect: t('SshConnection.connect')
}))

function elapsed(ms: number): string {
  return t('SshConnection.elapsed', { seconds: Math.max(0, Math.floor(ms / 1000)) })
}

function Elapsed({ since }: { since: number }) {
  return <span className="ssh-connection-time">{elapsed(useNow(1000) - since)}</span>
}

export function SshConnectionStatus({ progress, reconnecting, rpcError }: {
  progress: SshStartupProgress
  reconnecting: boolean
  rpcError: string | null
}) {
  const [open, setOpen] = useState(false)
  const [mountedAt] = useState(Date.now)
  const { host, steps } = progress
  const failure = reconnecting ? null : progress.failure
  const last = steps[steps.length - 1] ?? steps[0]
  const label = failure
    ? t(failure.fellBack ? 'SshConnection.fellBack' : 'SshConnection.failed')
    : reconnecting ? t('SshConnection.reconnecting') : STAGE_LABEL[last.stage]
  const since = reconnecting ? mountedAt : last.at
  const problem = failure?.problem
  const detail = problem && 'detail' in problem ? problem.detail.trim() : progress.tunnelError ?? rpcError
  const title = t('SshConnection.title', { host })
  return (
    <span className="menu-anchor ssh-connection-anchor">
      <button
        type="button"
        className="connection ssh-connection"
        data-state={failure ? 'waiting-for-core' : 'connecting'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title={title}
      >
        <span className="connection-dot" aria-hidden="true" />
        <span className="ssh-connection-label">{label}</span>
        {!failure && <Elapsed since={since} />}
      </button>
      {open && (
        <Popover label={title} side="above" onClose={() => setOpen(false)}>
          <div className="ssh-connection-details">
            <strong>{title}</strong>
            <ol className="ssh-connection-steps">
              {reconnecting ? (
                <li aria-current="step"><span className="connection-dot" aria-hidden="true" /><span>{label}</span><Elapsed since={since} /></li>
              ) : steps.map(({ stage, at }, index) => {
                const next = steps[index + 1]
                const endedAt = next?.at ?? failure?.at
                const current = !next && !failure
                return (
                  <li key={stage} aria-current={current ? 'step' : undefined} data-failed={!next && Boolean(failure)}>
                    {next ? <CheckIcon /> : failure ? <CloseIcon /> : <span className="connection-dot" aria-hidden="true" />}
                    <span>{STAGE_LABEL[stage]}</span>
                    {endedAt === undefined ? <Elapsed since={at} /> : <span className="ssh-connection-time">{elapsed(endedAt - at)}</span>}
                  </li>
                )
              })}
            </ol>
            {problem && <p role="alert">{problemContent(problem, { kind: 'ssh', host })?.title}</p>}
            {detail && <pre className="backend-location-detail">{detail}</pre>}
            {failure?.fellBack && <p>{t('SshConnection.localTasks')}</p>}
            {failure?.fellBack && (
              <button type="button" className="menu-item" onClick={() => { setOpen(false); setSettingsOpen(true, 'backend-location') }}>
                {t('BackendLocation.title')}
              </button>
            )}
          </div>
        </Popover>
      )}
    </span>
  )
}
