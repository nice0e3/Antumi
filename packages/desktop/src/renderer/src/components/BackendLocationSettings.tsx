import { SupportActions } from './ContactAuthor'
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { BackendLocation, ptyNeedsNewerLibc, type BackendLocationState, type BackendProblem, type SavedSshServer } from '../../../shared/backend-location'
import { serverLabel, serverName, serverNameOrHost } from '../backend-location-labels'
import { readBackendLocation, sameLocation, switchBackendLocation, useBackendLocation, type RemoteLocation } from '../backend-location-state'
import { askConfirm, askConfirmWithOption } from '../confirm-dialog'
import { saveBackendServer } from '../desktop-bridge'
import { t, tr } from '../i18n'
import { setPreference, usePreferences } from '../preferences'
import { ChatPicker, type PickerOption } from './ChatPicker'
import { CopyButton } from './CopyButton'
import { PlusIcon, WarningIcon } from './icons'
import { SettingsRow, Toggle } from './SettingsControls'

// 设置 → 工作区 → 运行位置. See docs/WSL.md and docs/REMOTE.md.

const LOCAL = 'local'
const WSL_PREFIX = 'wsl:'
const SSH = 'ssh'
const SAVED_PREFIX = 'saved:'
const CURRENT_PREFIX = 'current:'

// The picker value standing for where the app is now. An ssh server kept in the list is the
// saved entry itself, so the check sits on the row the user recognises.
function valueOf(state: BackendLocationState): string {
  const location = state.chosen
  if (location.kind === 'ssh') {
    const saved = (state.servers ?? []).some((server) => server.host === location.host)
    return saved ? `${SAVED_PREFIX}${location.host}` : `${CURRENT_PREFIX}${location.host}`
  }
  return location.kind === 'local' ? LOCAL : `${WSL_PREFIX}${location.distro}`
}

function locationLabel(location: BackendLocation, state?: BackendLocationState): string {
  if (location.kind === 'ssh') return state ? serverLabel(state, location.host) : t('BackendLocation.ssh', { host: location.host })
  return location.kind === 'local' ? t('BackendLocation.local') : t('BackendLocation.wsl', { distro: location.distro })
}

export function backendLocationOptions(state: BackendLocationState, actions?: {
  rename?: (server: SavedSshServer) => void
  remove?: (server: SavedSshServer) => void
}): PickerOption[] {
  const distros = state.wsl ? state.distros ?? [] : []
  const chosen = state.chosen.kind === 'wsl' ? state.chosen.distro : null
  const chosenSsh = state.chosen.kind === 'ssh' ? state.chosen : null
  const servers = state.servers ?? []
  const chosenSaved = chosenSsh !== null && servers.some((server) => server.host === chosenSsh.host)
  return [
    { value: LOCAL, label: t('BackendLocation.local'), description: t('BackendLocation.localDescription') },
    ...distros.map((distro) => ({
      value: `${WSL_PREFIX}${distro.name}`,
      label: t('BackendLocation.wsl', { distro: distro.name }),
      description: [distro.isDefault ? t('BackendLocation.distroDefault') : null, distro.version === 1 ? t('BackendLocation.distroWsl1') : 'WSL 2'].filter(Boolean).join(' · '),
      disabled: distro.version === 1
    })),
    // The chosen one stays shown when wsl.exe no longer lists it, or would not say.
    ...(chosen !== null && !distros.some((distro) => distro.name === chosen)
      ? [{ value: `${WSL_PREFIX}${chosen}`, label: t('BackendLocation.wsl', { distro: chosen }), description: state.distros ? t('BackendLocation.distroMissing') : null, disabled: true }]
      : []),
    // Kept servers, the chosen one included so the check finds it where the user left it. A named
    // server keeps its destination underneath, so two names that look alike are still told apart.
    ...servers.map((server) => {
      const label = serverNameOrHost(state, server.host)
      return {
        value: `${SAVED_PREFIX}${server.host}`,
        label: server.name || t('BackendLocation.ssh', { host: server.host }),
        description: server.name ? server.host : t('BackendLocation.savedServer'),
        ...(actions?.rename ? {
          edit: { label: t('BackendLocation.renameServerLabel', { host: label }), onSelect: () => actions.rename?.(server) }
        } : {}),
        ...(actions?.remove ? {
          delete: { label: t('BackendLocation.deleteServerLabel', { host: label }), onSelect: () => actions.remove?.(server) }
        } : {})
      }
    }),
    // Connected but not kept: shown among the servers, and marked as not yet saved.
    ...(chosenSsh !== null && !chosenSaved
      ? [{ value: `${CURRENT_PREFIX}${chosenSsh.host}`, label: locationLabel(chosenSsh, state), description: t('BackendLocation.unsavedServer') }]
      : []),
    // A server not met yet goes last, marked with a plus and a dashed box, as the board's
    // quick-add row, apart from the places already kept.
    ...(state.ssh || state.chosen.kind === 'ssh'
      ? [{ value: SSH, label: t('BackendLocation.sshOption'), description: t('BackendLocation.sshOptionDescription'), leading: <PlusIcon />, outlined: true }]
      : [])
  ]
}

function Command({ command }: { command: string }) {
  return (
    <span className="backend-location-command">
      <code>{command}</code>
      <CopyButton text={command} label={t('InstalledAgentsSettings.copyCommand')} />
    </span>
  )
}

function Detail({ text }: { text: string }) {
  return text.trim() ? <pre className="backend-location-detail">{text.trim()}</pre> : null
}

function NodeFix() {
  return (
    <>
      <p>{t('BackendLocation.problemNodeFix')}</p>
      <p>{t('BackendLocation.problemNodeNvm')}</p>
      <Command command="nvm install 24 && nvm alias default 24" />
      <p>{t('BackendLocation.problemNodeApt')}</p>
      <Command command="curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -" />
      <Command command="sudo apt-get install -y nodejs" />
    </>
  )
}

function SshNodeFix() {
  return (
    <>
      <p>{t('BackendLocation.problemNodeFixSsh')}</p>
      <p>{t('BackendLocation.problemNodeNvm')}</p>
      <Command command="nvm install 24 && nvm alias default 24" />
      <p>{t('BackendLocation.problemNodeApt')}</p>
      <Command command="curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -" />
      <Command command="sudo apt-get install -y nodejs" />
    </>
  )
}

type ProblemContent = { title: string; body: ReactNode; retry: boolean; acceptSharedStorage?: boolean }

// What went wrong on a server, as a title, and what to do about it; null for a problem only WSL has.
function sshProblemContent(problem: BackendProblem, host: string, label = host): ProblemContent | null {
  switch (problem.kind) {
    case 'ssh-unavailable':
      return { title: t('BackendLocation.problemSshUnavailable'), body: <p>{t('BackendLocation.problemSshUnavailableFix')}</p>, retry: true }
    case 'ssh-host-key':
      return { title: t('BackendLocation.problemSshHostKey', { host: label }), body: <><p>{t('BackendLocation.problemSshHostKeyFix')}</p><Command command={`ssh ${host}`} /><Detail text={problem.detail} /></>, retry: true }
    case 'ssh-auth':
      return { title: t('BackendLocation.problemSshAuth', { host: label }), body: <><p>{t('BackendLocation.problemSshAuthFix')}</p><Detail text={problem.detail} /></>, retry: true }
    case 'ssh-unreachable':
      return { title: t('BackendLocation.problemSshUnreachable', { host: label }), body: <><p>{t('BackendLocation.problemSshUnreachableFix')}</p><Detail text={problem.detail} /></>, retry: true }
    case 'ssh-shared-storage':
      return {
        title: t('BackendLocation.problemSshSharedStorage', { host: label, filesystem: problem.filesystem }),
        body: <p>{t('BackendLocation.problemSshSharedStorageFix')}</p>,
        // Restarting still helps once the data folder has moved to a local disk.
        retry: true,
        acceptSharedStorage: true
      }
    case 'os':
      return { title: t('BackendLocation.problemOs', { host: label, os: problem.os }), body: null, retry: false }
    case 'arch':
      return { title: t('BackendLocation.problemArchSsh', { host: label, arch: problem.arch }), body: null, retry: false }
    case 'linger':
      return { title: t('BackendLocation.problemLinger', { host: label }), body: <><p>{t('BackendLocation.problemLingerFix')}</p><Command command="sudo loginctl enable-linger $USER" /></>, retry: true }
    case 'login-environment':
      return { title: t('BackendLocation.problemLoginSsh', { host: label }), body: <><p>{t('BackendLocation.problemLoginSshFix')}</p><Command command={`ssh ${host}`} /></>, retry: true }
    case 'node-missing':
      return { title: t('BackendLocation.problemNodeMissingSsh', { host: label }), body: <SshNodeFix />, retry: true }
    case 'node-old':
      return { title: t('BackendLocation.problemNodeOldSsh', { host: label, version: problem.version }), body: <><p>{tr('BackendLocation.problemNodeFound', { path: <code>{problem.path}</code> })}</p><SshNodeFix /></>, retry: true }
    case 'node-download':
      return { title: t('BackendLocation.problemNodeDownloadSsh', { host: label }), body: <><p>{t('BackendLocation.problemNodeDownloadFix')}</p><Detail text={problem.detail} /><SshNodeFix /></>, retry: true }
    case 'install':
      return { title: t('BackendLocation.problemInstallSsh', { host: label }), body: <Detail text={problem.detail} />, retry: true }
    case 'pty':
      return ptyNeedsNewerLibc(problem.detail)
        ? { title: t('BackendLocation.problemPtySsh', { host: label }), body: <><p>{t('BackendLocation.problemPtySshFix')}</p><Detail text={problem.detail} /></>, retry: true }
        : { title: t('BackendLocation.problemPtyLoadSsh', { host: label }), body: <><p>{t('BackendLocation.problemPtyLoadFix')}</p><Detail text={problem.detail} /></>, retry: true }
    case 'start':
      return { title: t('BackendLocation.problemStartSsh', { host: label }), body: <><p>{tr('BackendLocation.problemStartSshFix', { log: <code>~/.antumi/logs/core.log</code> })}</p><Detail text={problem.detail} /></>, retry: true }
    default:
      return null
  }
}

// What went wrong in a distro, as a title, and what to do about it; null for a problem only a
// server has. `distro` is the chosen one, which most problems are about without naming it.
function wslProblemContent(problem: BackendProblem, distro: string): ProblemContent | null {
  switch (problem.kind) {
    case 'wsl-unavailable':
      return { title: t('BackendLocation.problemWslUnavailable'), body: <><p>{t('BackendLocation.problemWslUnavailableFix')}</p><Command command="wsl --install" /></>, retry: true }
    case 'wsl-unknown':
      return { title: t('BackendLocation.problemWslUnknown', { distro }), body: <><p>{t('BackendLocation.problemWslUnknownFix')}</p><Detail text={problem.detail} /></>, retry: true }
    case 'distro-missing':
      return { title: t('BackendLocation.problemDistroMissing', { distro: problem.distro }), body: <p>{t('BackendLocation.problemDistroMissingFix')}</p>, retry: false }
    case 'distro-wsl1':
      return { title: t('BackendLocation.problemWsl1', { distro: problem.distro }), body: <><p>{t('BackendLocation.problemWsl1Fix')}</p><Command command={`wsl --set-version ${problem.distro} 2`} /></>, retry: true }
    case 'arch':
      return { title: t('BackendLocation.problemArch', { distro, arch: problem.arch }), body: null, retry: false }
    case 'login-environment':
      return { title: t('BackendLocation.problemLogin', { distro }), body: <><p>{t('BackendLocation.problemLoginFix')}</p><Command command={`wsl -d ${distro}`} /></>, retry: true }
    case 'node-missing':
      return { title: t('BackendLocation.problemNodeMissing', { distro }), body: <NodeFix />, retry: true }
    case 'node-old':
      return { title: t('BackendLocation.problemNodeOld', { distro, version: problem.version }), body: <><p>{tr('BackendLocation.problemNodeFound', { path: <code>{problem.path}</code> })}</p><NodeFix /></>, retry: true }
    case 'node-download':
      return { title: t('BackendLocation.problemNodeDownload', { distro }), body: <><p>{t('BackendLocation.problemNodeDownloadFix')}</p><Detail text={problem.detail} /><NodeFix /></>, retry: true }
    case 'install':
      return { title: t('BackendLocation.problemInstall', { distro }), body: <Detail text={problem.detail} />, retry: true }
    case 'pty':
      return ptyNeedsNewerLibc(problem.detail)
        ? { title: t('BackendLocation.problemPty', { distro }), body: <><p>{t('BackendLocation.problemPtyFix')}</p><Detail text={problem.detail} /></>, retry: true }
        : { title: t('BackendLocation.problemPtyLoad', { distro }), body: <><p>{t('BackendLocation.problemPtyLoadFix')}</p><Detail text={problem.detail} /></>, retry: true }
    case 'start':
      return { title: t('BackendLocation.problemStart', { distro }), body: <><p>{tr('BackendLocation.problemStartFix', { log: <code>~/.antumi/logs/core.log</code> })}</p><Detail text={problem.detail} /></>, retry: true }
    default:
      return null
  }
}

// What went wrong where the user chose, as a title, and what to do about it.
export function problemContent(problem: BackendProblem, where: RemoteLocation, state?: BackendLocationState): ProblemContent | null {
  return where.kind === 'ssh'
    ? sshProblemContent(problem, where.host, state ? serverNameOrHost(state, where.host) : where.host)
    : wslProblemContent(problem, where.distro)
}

// The other place has its own tasks, conversations and settings, and the app restarts at once:
// neither is something to find out after the fact.
export async function confirmSwitch(location: BackendLocation, state?: BackendLocationState): Promise<boolean> {
  if (!usePreferences.getState().backendSwitchConfirm) return true
  const question = location.kind === 'local'
    ? t('BackendLocation.confirmLocal')
    : location.kind === 'ssh' ? t('BackendLocation.confirmSsh', { host: state ? serverNameOrHost(state, location.host) : location.host }) : t('BackendLocation.confirmWsl', { distro: location.distro })
  const answer = await askConfirmWithOption({
    message: `${question} ${t('BackendLocation.confirmBody')}`,
    confirm: t('BackendLocation.confirmAction'),
    option: { label: t('BackendLocation.doNotAskAgain'), checked: false }
  })
  if (!answer) return false
  if (answer.option) setPreference('backendSwitchConfirm', false)
  return true
}

// Empty where the app cannot run its backend elsewhere; the page lists the section only where it can.
export function BackendLocationSettings(): ReactElement {
  const state = useBackendLocation((s) => s.state)
  return state && (state.wsl || state.ssh) ? <BackendLocationRows state={state} /> : <></>
}

// The place a picker value names; null for the entry that asks for a server to be typed in.
export function locationOfOption(state: BackendLocationState, value: string): BackendLocation | null {
  if (value === LOCAL) return { kind: 'local' }
  if (value.startsWith(WSL_PREFIX)) return { kind: 'wsl', distro: value.slice(WSL_PREFIX.length) }
  if (value.startsWith(CURRENT_PREFIX)) {
    const host = value.slice(CURRENT_PREFIX.length)
    return state.chosen.kind === 'ssh' && state.chosen.host === host ? state.chosen : null
  }
  if (value.startsWith(SAVED_PREFIX)) {
    const host = value.slice(SAVED_PREFIX.length)
    const server = (state.servers ?? []).find((saved) => saved.host === host)
    return server ? { kind: 'ssh', host: server.host, allowSharedStorage: server.allowSharedStorage } : null
  }
  return null
}

// The server as typed: what ssh takes as a destination, or null with why not.
export function sshLocation(typed: string): Extract<BackendLocation, { kind: 'ssh' }> | null {
  const parsed = BackendLocation.safeParse({ kind: 'ssh', host: typed.trim() })
  return parsed.success && parsed.data.kind === 'ssh' ? parsed.data : null
}

function fellBackText(where: RemoteLocation, state: BackendLocationState): string {
  return where.kind === 'ssh' ? t('BackendLocation.fellBackSsh', { host: serverNameOrHost(state, where.host) }) : t('BackendLocation.fellBack', { distro: where.distro })
}

function BackendLocationRows({ state }: { state: BackendLocationState }) {
  const reading = useBackendLocation((s) => s.reading)
  const [switching, setSwitching] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteFailed, setDeleteFailed] = useState(false)
  // A server not met yet: the form opens from the picker and closes when another place is chosen.
  const [askingHost, setAskingHost] = useState(false)
  const [typedHost, setTypedHost] = useState('')
  const [saveDraft, setSaveDraft] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [saveCurrentName, setSaveCurrentName] = useState('')
  const [savingCurrent, setSavingCurrent] = useState(false)
  const [saveCurrentFailed, setSaveCurrentFailed] = useState(false)
  const [renamingHost, setRenamingHost] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameFailed, setRenameFailed] = useState(false)
  const switchConfirm = usePreferences((s) => s.backendSwitchConfirm)

  const apply = async (location: BackendLocation) => {
    setSwitching(true)
    setFailed(false)
    // The app relaunches on the desktop, or moves the backend live with the page covered by the
    // switching state; only a refusal is ours to report.
    const outcome = await switchBackendLocation(location)
    setSwitching(false)
    if (outcome === 'refused') setFailed(true)
  }
  const switchTo = async (location: BackendLocation, prepare?: () => Promise<boolean>) => {
    if (switching || sameLocation(location, state.chosen) || !await confirmSwitch(location, state)) return
    if (prepare && !await prepare()) return
    await apply(location)
  }
  const choose = async (value: string) => {
    setRenamingHost(null)
    if (value.startsWith(SAVED_PREFIX)) {
      const server = (state.servers ?? []).find((saved) => saved.host === value.slice(SAVED_PREFIX.length))
      if (!server) return
      setAskingHost(false)
      await switchTo({ kind: 'ssh', host: server.host, allowSharedStorage: server.allowSharedStorage })
      return
    }
    if (value === SSH) {
      setAskingHost(true)
      setFailed(false)
      setSaveFailed(false)
      return
    }
    setAskingHost(false)
    if (value.startsWith(CURRENT_PREFIX)) return
    await switchTo(value.startsWith(WSL_PREFIX) ? { kind: 'wsl', distro: value.slice(WSL_PREFIX.length) } : { kind: 'local' })
  }
  // A server typed again keeps the consent it was saved with, and offers its kept name.
  const typed = sshLocation(typedHost)
  const matchedServer = typed ? (state.servers ?? []).find((saved) => saved.host === typed.host) : undefined
  const server = typed && matchedServer?.allowSharedStorage === true ? { ...typed, allowSharedStorage: true } : typed
  // Opening the form for a host already kept starts from its name; typing a kept host while the
  // form is open does the same, without undoing a name or a save choice the user has made since.
  const matchedHost = matchedServer?.host ?? null
  const matchedName = matchedServer?.name ?? ''
  const autoName = useRef<string | null>(null)
  const wasAsking = useRef(false)
  useEffect(() => {
    const opened = askingHost && !wasAsking.current
    wasAsking.current = askingHost
    if (!askingHost) return
    if (matchedHost === null) {
      if (opened || autoName.current !== null) {
        setSaveDraft(false)
        setNameDraft('')
        autoName.current = null
      }
      return
    }
    setSaveDraft(true)
    setNameDraft((current) => opened || current === '' || current === autoName.current ? matchedName : current)
    autoName.current = matchedName
  }, [askingHost, matchedHost, matchedName])
  const chosenServer = state.chosen.kind === 'ssh' ? state.chosen : null
  const savedChosen = chosenServer ? (state.servers ?? []).find((server) => server.host === chosenServer.host) : undefined
  useEffect(() => {
    setSaveCurrentName(savedChosen?.name ?? '')
    setSaveCurrentFailed(false)
  }, [chosenServer?.host, savedChosen?.name])
  // Accepting shared storage is part of the location: main saves it and restarts the app like any
  // other switch, and the next connection is let through.
  const setSharedStorage = async (allow: boolean) => {
    if (!chosenServer || switching) return
    if (allow && !await askConfirm({ message: t('BackendLocation.confirmSharedStorage', { host: chosenServer.host }), confirm: t('BackendLocation.confirmSharedStorageAction') })) return
    await apply({ ...chosenServer, allowSharedStorage: allow })
  }
  // Offered once a server reports shared storage, so others are not asked about it up front.
  const showsSharedStorage = chosenServer !== null && (chosenServer.allowSharedStorage === true || state.problem?.kind === 'ssh-shared-storage')
  // The save choice is made while connecting, so the kept list holds the name from the start.
  const connect = async () => {
    if (!server || switching || saving) return
    await switchTo(server, async () => {
      if (!saveDraft) return true
      setSaving(true)
      setSaveFailed(false)
      try {
        const servers = await saveBackendServer({ host: server.host, name: nameDraft.trim() || undefined, allowSharedStorage: server.allowSharedStorage, saved: true })
        if (!servers) {
          setSaveFailed(true)
          return false
        }
        const current = useBackendLocation.getState().state
        if (current) useBackendLocation.setState({ state: { ...current, servers } })
        return true
      } finally {
        setSaving(false)
      }
    })
  }
  // Saving the server in use changes no connection, so it needs no restart.
  const saveCurrent = async () => {
    if (!chosenServer || savingCurrent) return
    setSavingCurrent(true)
    setSaveCurrentFailed(false)
    try {
      const servers = await saveBackendServer({ host: chosenServer.host, name: saveCurrentName.trim(), allowSharedStorage: chosenServer.allowSharedStorage, saved: true })
      if (!servers) {
        setSaveCurrentFailed(true)
        return
      }
      const current = useBackendLocation.getState().state
      if (current) useBackendLocation.setState({ state: { ...current, servers } })
    } finally {
      setSavingCurrent(false)
    }
  }
  // Renaming a kept server changes no connection either.
  const beginRename = (saved: SavedSshServer) => {
    setAskingHost(false)
    setRenamingHost(saved.host)
    setRenameDraft(saved.name ?? '')
    setRenameFailed(false)
  }
  const renameServer = async () => {
    if (!renamingHost || renaming) return
    setRenaming(true)
    setRenameFailed(false)
    try {
      const servers = await saveBackendServer({ host: renamingHost, name: renameDraft.trim(), saved: true })
      if (!servers) {
        setRenameFailed(true)
        return
      }
      const current = useBackendLocation.getState().state
      if (current) useBackendLocation.setState({ state: { ...current, servers } })
      setRenamingHost(null)
    } finally {
      setRenaming(false)
    }
  }
  // Removing a kept server changes no connection; one in use stays where it is, now unkept.
  const removeServer = async (saved: SavedSshServer) => {
    if (deleting) return
    if (!await askConfirm({ message: t('BackendLocation.confirmDeleteServer', { host: serverNameOrHost(state, saved.host) }), confirm: t('BackendLocation.deleteServer'), danger: true })) return
    setDeleting(true)
    setDeleteFailed(false)
    try {
      const servers = await saveBackendServer({ host: saved.host, saved: false })
      if (!servers) {
        setDeleteFailed(true)
        return
      }
      const current = useBackendLocation.getState().state
      if (current) useBackendLocation.setState({ state: { ...current, servers } })
    } finally {
      setDeleting(false)
    }
  }
  const options = backendLocationOptions(state, {
    rename: beginRename,
    remove: (saved) => void removeServer(saved)
  })

  const chosen = state.chosen.kind === 'local' ? null : state.chosen
  const fellBack = chosen !== null && state.running === 'local'
  const problem = state.problem && chosen !== null ? problemContent(state.problem, chosen, state) : null
  const showsWsl = state.wsl && (state.chosen.kind !== 'ssh')
  const showsHost = askingHost
  const recheck = (
    <button type="button" className="button" disabled={reading} onClick={() => void readBackendLocation()}>
      {reading ? t('BackendLocation.rechecking') : t('BackendLocation.recheck')}
    </button>
  )
  return (
    <>
      <SettingsRow
        label={t('BackendLocation.running')}
        description={fellBack && chosen ? fellBackText(chosen, state) : undefined}
        control={() => (
          <span className="backend-location-running" data-fell-back={fellBack || undefined}>
            {fellBack && <WarningIcon />}
            {state.running !== 'local' ? locationLabel(state.chosen, state) : t('BackendLocation.local')}
          </span>
        )}
      />
      <SettingsRow
        label={t('BackendLocation.choose')}
        description={[state.wsl ? t('BackendLocation.chooseDescription') : null, state.ssh ? t('BackendLocation.chooseDescriptionSsh') : null].filter(Boolean).join(' ')}
        control={() => (
          <ChatPicker
            label={t('BackendLocation.choose')}
            value={valueOf(state)}
            placeholder={locationLabel(state.chosen, state)}
            options={options}
            checkAtStart
            disabled={switching || deleting}
            size="large"
            placement="below"
            align="end"
            onChange={(value) => void choose(value)}
          />
        )}
      />
      {deleteFailed && <p className="backend-location-block" role="status" data-failed="true">{t('BackendLocation.deleteServerFailed')}</p>}
      {!switchConfirm && (
        <SettingsRow
          label={t('BackendLocation.switchConfirmOff')}
          description={t('BackendLocation.switchConfirmOffDescription')}
          control={() => (
            <button type="button" className="button" onClick={() => setPreference('backendSwitchConfirm', true)}>
              {t('BackendLocation.restoreSwitchConfirm')}
            </button>
          )}
        />
      )}
      {renamingHost && (
        <form className="backend-location-connect" onSubmit={(event) => { event.preventDefault(); void renameServer() }}>
          <SettingsRow
            label={t('BackendLocation.serverName')}
            description={t('BackendLocation.serverNameDescription')}
            control={() => (
              <input
                className="input backend-location-connect-input"
                aria-label={t('BackendLocation.serverName')}
                spellCheck={false}
                maxLength={60}
                placeholder={renamingHost}
                value={renameDraft}
                disabled={renaming}
                autoFocus
                onChange={(event) => setRenameDraft(event.target.value)}
              />
            )}
          />
          <div className="backend-location-connect-actions">
            <button type="button" className="button ghost" onClick={() => setRenamingHost(null)}>{t('BackendLocation.cancel')}</button>
            <button type="submit" className="button" disabled={renaming}>{t('BackendLocation.save')}</button>
          </div>
          {renameFailed && <p className="backend-location-connect-error" role="status">{t('BackendLocation.renameServerFailed')}</p>}
        </form>
      )}
      {!askingHost && !renamingHost && chosenServer && !savedChosen && (
        <form className="backend-location-connect" onSubmit={(event) => { event.preventDefault(); void saveCurrent() }}>
          <SettingsRow
            label={t('BackendLocation.serverName')}
            description={t('BackendLocation.saveCurrentServerDescription')}
            control={() => (
              <input
                className="input backend-location-connect-input"
                aria-label={t('BackendLocation.serverName')}
                spellCheck={false}
                maxLength={60}
                placeholder={chosenServer.host}
                value={saveCurrentName}
                disabled={savingCurrent}
                onChange={(event) => setSaveCurrentName(event.target.value)}
              />
            )}
          />
          <div className="backend-location-connect-actions">
            <button type="submit" className="button" disabled={savingCurrent}>{t('BackendLocation.save')}</button>
          </div>
          {saveCurrentFailed && <p className="backend-location-connect-error" role="status">{t('BackendLocation.saveServerFailed')}</p>}
        </form>
      )}
      {showsHost && (
        <form className="backend-location-connect" onSubmit={(event) => { event.preventDefault(); void connect() }}>
          <SettingsRow
            label={t('BackendLocation.sshHost')}
            description={typedHost.trim() && !server ? t('BackendLocation.sshHostInvalid') : t('BackendLocation.sshHostDescription')}
            control={() => (
              <input
                className="input mono backend-location-connect-input"
                aria-label={t('BackendLocation.sshHost')}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                placeholder="user@example.com"
                maxLength={255}
                value={typedHost}
                disabled={switching || saving}
                onChange={(event) => setTypedHost(event.target.value)}
              />
            )}
          />
          <SettingsRow
            label={t('BackendLocation.saveServer')}
            description={t('BackendLocation.saveServerDescription')}
            control={(labelId) => (
              <Toggle labelId={labelId} checked={saveDraft} disabled={switching || saving} onChange={setSaveDraft} />
            )}
          />
          {saveDraft && (
            <SettingsRow
              label={t('BackendLocation.serverName')}
              description={t('BackendLocation.serverNameDescription')}
              control={() => (
                <input
                  className="input backend-location-connect-input"
                  aria-label={t('BackendLocation.serverName')}
                  spellCheck={false}
                  maxLength={60}
                  placeholder={typed?.host ?? ''}
                  value={nameDraft}
                  disabled={switching || saving}
                  onChange={(event) => setNameDraft(event.target.value)}
                />
              )}
            />
          )}
          <div className="backend-location-connect-actions">
            <button type="button" className="button ghost" onClick={() => setAskingHost(false)}>{t('BackendLocation.cancel')}</button>
            <button type="submit" className="button" disabled={switching || saving || !server || sameLocation(server, state.chosen)}>
              {t('BackendLocation.sshConnect')}
            </button>
          </div>
          {saveFailed && <p className="backend-location-connect-error" role="status">{t('BackendLocation.saveServerFailed')}</p>}
        </form>
      )}
      {chosenServer && showsSharedStorage && (
        <SettingsRow
          label={t('BackendLocation.allowSharedStorage')}
          description={tr('BackendLocation.allowSharedStorageDescription', { host: <code>{chosenServer.host}</code> })}
          control={(labelId) => (
            <Toggle
              labelId={labelId}
              checked={chosenServer.allowSharedStorage === true}
              disabled={switching}
              onChange={(checked) => void setSharedStorage(checked)}
            />
          )}
        />
      )}
      {showsWsl && state.distros === null && <div className="backend-location-block"><p>{t('BackendLocation.unlisted')}</p><div>{recheck}</div></div>}
      {showsWsl && state.distros?.length === 0 && (
        <div className="backend-location-block">
          <p>{t('BackendLocation.noDistros')}</p>
          <Command command="wsl --install" />
          <div>{recheck}</div>
        </div>
      )}
      {state.newerBackend && state.running === 'ssh' && (
        <div className="backend-location-block backend-location-problem" role="status">
          <p className="backend-location-problem-title"><WarningIcon />{t('BackendLocation.newerBackend', { version: state.newerBackend })}</p>
        </div>
      )}
      {problem && (
        <div className="backend-location-block backend-location-problem" role="alert">
          <p className="backend-location-problem-title"><WarningIcon />{problem.title}</p>
          {problem.body}<SupportActions error={problem.title} />
          {problem.acceptSharedStorage && chosenServer && (
            <div>
              <button type="button" className="button" disabled={switching} onClick={() => void setSharedStorage(true)}>{t('BackendLocation.acceptSharedStorage')}</button>
            </div>
          )}
          {problem.retry && (
            <div>
              <button type="button" className="button" disabled={switching} onClick={() => void apply(state.chosen)}>{t('BackendLocation.restart')}</button>
            </div>
          )}
        </div>
      )}
      {(switching || failed) && (
        <p className="backend-location-block" role="status" data-failed={failed || undefined}>
          {failed ? t('BackendLocation.switchFailed') : t('BackendLocation.restarting')}{failed && <SupportActions error={t('BackendLocation.switchFailed')} />}
        </p>
      )}
      <p className="backend-location-block">{state.chosen.kind === 'ssh' ? t('BackendLocation.notYetSsh') : t('BackendLocation.notYet')}</p>
    </>
  )
}
