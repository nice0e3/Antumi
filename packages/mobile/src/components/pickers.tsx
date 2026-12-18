import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Brain, Cpu, ShieldCheck } from 'lucide-react-native'
import { permissionModesForClient, startModes, agentDescriptor, providerEndpoint, type AgentKind, type ChatCatalog, type ChatPermissionMode } from '@antumi/protocol'
import { AgentMark } from './agent-mark'
import { ChoiceList, Sheet } from './sheet'
import { Button, Chip, ListGroup, ListRow, Muted, SectionLabel, tap } from './ui'
import { providerChoiceShown, servingProviders } from '../provider-choice'
import { requestFailure } from '../request-failure'
import { t } from '../i18n'
import { agentName, effortDetail, effortName, folderName, globalPermissionModeName, modeDescription, modeName } from '../labels'
import { resolveStartPermissionMode } from '../start-permission'
import { keptStartTier, serviceTierChoices } from '../service-tier'
import { agentCatalog, readyAgents, projectFolders, recentProjects, useSession, rememberProvider } from '../session'
import { radius, space, type, useTheme } from '../theme'

// What a new conversation or task is made with: an agent the computer has ready, in one of its
// recent projects by default. Each starts on the first offered, or on initialAgent where it is ready.
export function useStartChoices(initialAgent?: AgentKind) {
  const [projects, setProjects] = useState<string[] | null>(null)
  const [project, setProject] = useState<string | null>(null)
  const choices = useReadyAgents(undefined, initialAgent)
  // Asked again on each connection, so a sheet opened while reconnecting fills in once online.
  const welcome = useSession((state) => state.welcome)
  useEffect(() => {
    if (!welcome) return
    let live = true
    void recentProjects().then((list) => {
      if (!live) return
      setProjects(list)
      setProject((current) => current ?? list[0] ?? null)
    })
    return () => { live = false }
  }, [welcome])
  return { projects, project, setProject, ...choices }
}

export function useReadyAgents(exclude?: AgentKind, initial?: AgentKind) {
  const welcome = useSession((state) => state.welcome)
  const disabledAgents = useSession((state) => state.disabledAgents)
  const disabledKey = disabledAgents === undefined ? undefined : [...disabledAgents].sort().join(',')
  const [result, setResult] = useState<{ welcome: typeof welcome; disabledKey: string | undefined; attempt: number; agents: Awaited<ReturnType<typeof readyAgents>> } | null>(null)
  const [pickedAgent, setAgent] = useState<AgentKind | null>(initial ?? null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!welcome) return
    if (result?.welcome === welcome && result.attempt === attempt && (disabledKey === undefined || result.disabledKey === disabledKey)) return
    let live = true
    void readyAgents().then((agents) => {
      if (!live) return
      const latest = useSession.getState().disabledAgents
      const resolvedKey = latest === undefined ? undefined : [...latest].sort().join(',')
      setResult({ welcome, disabledKey: resolvedKey, attempt, agents })
    })
    return () => { live = false }
  }, [welcome, disabledKey, attempt, result])
  const current = result?.welcome === welcome ? result : null
  const offered = current?.agents?.filter(({ agent }) => agent !== exclude && !disabledAgents?.includes(agent))
  const selected = offered?.find(({ agent }) => agent === pickedAgent) ?? offered?.[0]
  return {
    agents: offered?.map(({ agent }) => agent) ?? null,
    agent: selected?.agent ?? null,
    backend: selected?.backend ?? null,
    setAgent,
    agentsFailed: current?.agents === null,
    retryAgents: () => { setResult(null); setAttempt((current) => current + 1) }
  }
}

export function AgentPicker({ title, agents, agent, onPick, failed = false, onRetry, empty = t('noAgents') }: { title: string; agents: readonly AgentKind[] | null; agent: AgentKind | null; onPick: (agent: AgentKind) => void; failed?: boolean; onRetry?: () => void; empty?: string }) {
  const theme = useTheme()
  return (
    <View style={styles.section}>
      <SectionLabel title={title} />
      {failed ? <><Muted>{t('agentsUnavailable')}</Muted>{onRetry ? <Button label={t('retry')} onPress={onRetry} /> : null}</> : agents?.length === 0 ? <Muted>{empty}</Muted> : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.agentScroll} contentContainerStyle={styles.agents}>
        {agents?.map((kind) => {
          const selected = kind === agent
          return (
            <Pressable key={kind} onPress={() => { tap(); onPick(kind) }} style={[styles.agent, { backgroundColor: selected ? theme.accentSoft : theme.surface, borderColor: selected ? theme.accent : theme.border }]}>
              <AgentMark agent={kind} size={16} color={selected ? theme.accent : theme.text} />
              <Text style={[type.secondary, styles.agentName, { color: selected ? theme.accent : theme.text }]}>{agentName(kind)}</Text>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )
}

// Recent projects in a sheet, several for one conversation or task: the first picked is the
// primary, where the agent works; picking it away hands that to the next. The last one stays.
export function ProjectsSheet({ projects, picked, onChange, onClose, browse = false }: { browse?: boolean; projects: readonly string[]; picked: readonly string[]; onChange: (picked: string[]) => void; onClose: () => void }) {
  const [trail, setTrail] = useState<string[] | null>(null)
  if (trail) return <Sheet title={t('otherFolder')} onClose={onClose}>
    <Button label={t('back')} onPress={() => setTrail(trail.length ? trail.slice(0, -1) : null)} />
    <FolderBrowser key={trail.at(-1) ?? ''} path={trail.at(-1)} onOpen={(path) => setTrail([...trail, path])}
      onPick={(path) => {
        onChange([path, ...picked.slice(1).filter((other) => other !== path)])
        onClose()
      }} />
  </Sheet>
  const toggle = (path: string) => {
    if (!picked.includes(path)) return onChange([...picked, path])
    if (picked.length > 1) onChange(picked.filter((each) => each !== path))
  }
  return (
    <Sheet title={t('projects')} onClose={onClose}>
      {browse && <Button label={t('otherFolder')} onPress={() => setTrail([])} />}
      {projects.length > 0 && <Muted>{t('projectsHint')}</Muted>}
      <ChoiceList
        choices={[...new Set([...projects, ...picked])].map((path) => ({ value: path, label: path === picked[0] ? `${folderName(path)} · ${t('primaryProject')}` : folderName(path), detail: path }))}
        current={picked}
        onPick={toggle}
      />
    </Sheet>
  )
}

function FolderBrowser({ path, onOpen, onPick }: {
  path?: string; onOpen: (path: string) => void; onPick: (path: string) => void
}) {
  const [listing, setListing] = useState<Awaited<ReturnType<typeof projectFolders>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void projectFolders(path).then((found) => { if (live) setListing(found) }, (error) => { if (live) setError(requestFailure(error)) })
    return () => { live = false }
  }, [path])
  if (error) return <Muted>{error}</Muted>
  if (!listing) return <Muted>…</Muted>
  return <>
    <Muted>{listing.path}</Muted>
    <Button label={t('useAsPrimary')} onPress={() => onPick(listing.path)} />
    <ChoiceList choices={listing.folders.map((value) => ({ value, label: folderName(value) }))} current={null} onPick={onOpen} />
  </>
}

const EMPTY_PROVIDER_DEFAULTS: Record<string, string | null> = {}
const EMPTY_FEATURES: readonly string[] = []

type StartPick = { model?: string; effort?: string; mode?: ChatPermissionMode; serviceTier?: string }

// What a new chat starts with, as on the computer: the agent's default model and mode unless one is
// picked, and an effort only once picked (the model's own otherwise). Picks are kept per agent, so
// switching back finds them; a mode or effort the picked model does not take falls back. A handoff
// passes the chat's provider, and its mode, which an agent offering it takes over in unless picked.
export function useStartOptions(agent: AgentKind | null, from: { modelProvider?: string | null; mode?: string | null; defaultMode?: ChatPermissionMode | null; backend?: string | null } = {}) {
  const defaults = useSession((state) => state.settings.defaultProviders?.[state.current ?? ''] ?? EMPTY_PROVIDER_DEFAULTS)
  const providers = useSession((state) => state.providers)
  const [providerPicks, setProviderPicks] = useState<Partial<Record<AgentKind, string | null>>>({})
  const providerId = agent ? providerPicks[agent] !== undefined ? providerPicks[agent] : from.modelProvider !== undefined ? from.modelProvider : defaults[agent] ?? null : null
  const selected = providers.find((provider) => provider.id === providerId)
  const key = `${agent}|${providerId ?? ''}|${selected?.revision ?? ''}`
  const [catalogs, setCatalogs] = useState<Record<string, ChatCatalog | null>>({})
  const [picks, setPicks] = useState<Record<string, StartPick>>({})
  const features = useSession((state) => state.welcome?.features ?? EMPTY_FEATURES)
  useEffect(() => {
    if (!agent || key in catalogs) return
    let live = true
    void agentCatalog(agent, providerId).then((catalog) => {
      if (live) setCatalogs((current) => ({ ...current, [key]: catalog }))
    })
    return () => { live = false }
  }, [agent, catalogs, providerId, key])
  if (!agent) return null
  const pick = picks[key] ?? {}
  const models = catalogs[key]?.models ?? []
  const model = models.find((each) => each.id === pick.model) ?? models.find((each) => each.isDefault) ?? models[0] ?? null
  const onProvider = Boolean(selected && providerEndpoint(selected, agent))
  const nativeModes = features.includes('codebuddy-native-permission-modes')
  const modes = permissionModesForClient(agent, startModes(agent, model ?? undefined, from.backend, onProvider), features.includes('dsh-native-permission-presets'))
    .filter((mode) => nativeModes || (mode !== 'dontAsk' && mode !== 'fullAccess'))
  const efforts = model?.efforts ?? []
  // The agent's speed tiers on its own account; unpicked, the computer starts at the agent's default.
  const serviceTiers = serviceTierChoices(features, agent, Boolean(providerId), model)
  const serviceTier = serviceTiers ? keptStartTier(model, pick.serviceTier) ?? null : null
  const loading = !(key in catalogs)
  const resolvedMode = resolveStartPermissionMode({
    agent,
    offeredModes: modes,
    pickedMode: pick.mode,
    fromMode: from.mode,
    defaultMode: from.defaultMode,
    loading,
    backend: from.backend,
    onProvider
  })
  const set = (next: StartPick) => setPicks((current) => ({ ...current, [key]: { ...current[key], ...next } }))
  return {
    modelProvider: providerId ?? null,
    pickProvider: (value: string | null) => { setProviderPicks((current) => ({ ...current, [agent]: value })); void rememberProvider(agent, value) },
    loading,
    models,
    model,
    modes,
    mode: resolvedMode.mode,
    defaultModeFallback: resolvedMode.fallbackFrom,
    efforts,
    effort: pick.effort && efforts.includes(pick.effort) ? pick.effort : null,
    // Only a new conversation takes one (conversations.create), so it stays out of picked.
    serviceTiers,
    serviceTier,
    // Sent only when picked: left out, the computer starts the agent's own.
    picked: { modelProvider: providerId ?? null, model: pick.model && model?.id === pick.model ? pick.model : undefined, effort: pick.effort && efforts.includes(pick.effort) ? pick.effort : undefined },
    // A speed tier the new model does not offer goes with the old one, as on the computer.
    pickModel: (id: string) => set({ model: id, serviceTier: keptStartTier(models.find((each) => each.id === id), pick.serviceTier) }),
    pickEffort: (effort: string) => set({ effort }),
    pickServiceTier: (tier: string | null) => set({ serviceTier: tier ?? undefined }),
    pickMode: (mode: ChatPermissionMode) => set({ mode })
  }
}

// A model's name as its agent's catalog on that provider gives it; null until read, offline, or
// where the catalog does not list it (then show the id, cut from its head: its end names the model).
export function useModelLabel(agent: AgentKind | null | undefined, provider: string | null | undefined, model: string | null | undefined): string | null {
  const online = useSession((state) => state.status === 'online')
  const key = `${agent ?? ''}|${provider ?? ''}|${model ?? ''}`
  const [found, setFound] = useState<{ key: string; label: string | null }>()
  useEffect(() => {
    if (!agent || !model || !online) return
    let live = true
    void agentCatalog(agent, provider ?? null).then((catalog) => {
      if (live) setFound({ key, label: catalog?.models.find((each) => each.id === model)?.label ?? null })
    })
    return () => { live = false }
  }, [agent, provider, model, online, key])
  return found?.key === key ? found.label : null
}

// chip: as a chip in a row of them (the new sheet's) rather than a row of its own. Nothing at all
// where there is no provider to pick.
export function ProviderChoice({ agent, value, onChange, disabled = false, chip = false }: { agent: AgentKind; value: string | null; onChange(value: string | null): void; disabled?: boolean; chip?: boolean }) {
  const [open, setOpen] = useState(false)
  const providers = useSession((state) => state.providers)
  const supported = useSession((state) => state.welcome?.features.includes('provider-selection-v2') ?? false)
  if (!supported || !agentDescriptor(agent).capabilities.modelProviders.length) return null
  const choices = servingProviders(providers, agent)
  if (!providerChoiceShown(value, choices)) return null
  const name = value ? choices.find((provider) => provider.id === value)?.name ?? t('providerUnavailable') : t('ownConfiguration')
  return <>
    {chip ? <Chip label={t('provider')} value={name} disabled={disabled} onPress={() => setOpen(true)} />
      : <ListGroup><ListRow title={t('provider')} subtitle={name} {...(!disabled ? { onPress: () => setOpen(true) } : {})} /></ListGroup>}
    {open && <Sheet title={t('provider')} onClose={() => setOpen(false)}>
      <ChoiceList choices={[{ value: '', label: t('ownConfiguration') }, ...choices.map((provider) => ({ value: provider.id, label: provider.name }))]} current={value ?? ''}
        onPick={(picked) => { onChange(picked || null); setOpen(false) }} />
      <Muted>{t('configureProvidersOnComputer')}</Muted>
    </Sheet>}
  </>
}

export type StartOptions = NonNullable<ReturnType<typeof useStartOptions>>
export type StartOptionKind = 'mode' | 'model' | 'effort' | 'serviceTier'

// What the picked mode means, and a warning when the default one could not be had or it lets the
// agent do anything.
export function startModeNote(agent: AgentKind, options: StartOptions): { text: string | null; tone: 'waiting' | 'danger' | 'muted' } {
  const description = modeDescription(agent, options.mode)
  const text = options.defaultModeFallback
    ? t(description ? 'defaultPermissionFallbackWithDescription' : 'defaultPermissionFallback', {
        requested: globalPermissionModeName(options.defaultModeFallback),
        agent: agentName(agent),
        actual: modeName(agent, options.mode),
        description: description ?? ''
      })
    : description
  return { text, tone: options.defaultModeFallback ? 'waiting' : options.mode === 'bypass' || options.mode === 'fullAccess' || options.mode === 'danger-full-access' ? 'danger' : 'muted' }
}

// The choices for one of the start options, in a sheet. modes: those offered, when fewer than the agent's.
export function StartOptionSheet({ agent, options, picking, onClose, modes = options.modes }: { agent: AgentKind; options: StartOptions; picking: StartOptionKind; onClose: () => void; modes?: readonly ChatPermissionMode[] }) {
  return (
    <Sheet title={t(picking === 'mode' ? 'permissionMode' : picking)} onClose={onClose}>
      {picking === 'mode' ? (
        <ChoiceList choices={modes.map((mode) => ({ value: mode, label: modeName(agent, mode), detail: modeDescription(agent, mode) }))} current={options.mode} detailLines={3}
          onPick={(mode) => { pickMode(modes, mode, options.pickMode); onClose() }} />
      ) : picking === 'model' ? (
        <ChoiceList choices={options.models.map((each) => ({ value: each.id, label: each.label, detail: each.description }))} current={options.model?.id ?? null}
          onPick={(id) => { options.pickModel(id); onClose() }} />
      ) : picking === 'serviceTier' ? (
        <ChoiceList choices={[{ value: '', label: t('followDefault') }, ...options.serviceTiers ?? []]} current={options.serviceTier ?? ''}
          onPick={(tier) => { options.pickServiceTier(tier || null); onClose() }} />
      ) : (
        <ChoiceList choices={options.efforts.map((effort) => ({ value: effort, label: effortName(effort), detail: effortDetail(effort) }))} current={options.effort}
          onPick={(effort) => { options.pickEffort(effort); onClose() }} />
      )}
    </Sheet>
  )
}

// The mode, model and effort an agent starts in, each row opening its choices in a sheet.
export function StartOptionsGroup({ agent, options }: { agent: AgentKind; options: StartOptions }) {
  const theme = useTheme()
  const [picking, setPicking] = useState<StartOptionKind | null>(null)
  const value = (label: string, color = theme.textMuted) => <Text style={[type.secondary, styles.value, { color }]} numberOfLines={1}>{label}</Text>
  const note = startModeNote(agent, options)
  return (
    <>
      <ProviderChoice agent={agent} value={options.modelProvider} onChange={options.pickProvider} />
      <ListGroup title={t('options')}>
        <ListRow
          leading={<ShieldCheck size={20} color={options.mode === 'bypass' || options.mode === 'fullAccess' || options.mode === 'danger-full-access' ? theme.danger : theme.textMuted} strokeWidth={1.8} />}
          title={t('permissionMode')}
          subtitle={note.text}
          subtitleTone={note.tone}
          subtitleLines={3}
          trailing={value(modeName(agent, options.mode), options.mode === 'bypass' || options.mode === 'fullAccess' || options.mode === 'danger-full-access' ? theme.danger : theme.textMuted)}
          onPress={() => setPicking('mode')}
        />
        {options.loading || options.models.length > 0 ? (
          <ListRow leading={<Cpu size={20} color={theme.textMuted} strokeWidth={1.8} />} title={t('model')} trailing={value(options.model?.label ?? '…')}
            {...(options.models.length > 0 ? { onPress: () => setPicking('model') } : {})} />
        ) : null}
        {options.efforts.length > 0 ? (
          <ListRow leading={<Brain size={20} color={theme.textMuted} strokeWidth={1.8} />} title={t('effort')} trailing={value(options.effort ? effortName(options.effort) : t('agentDefault'))} onPress={() => setPicking('effort')} />
        ) : null}
      </ListGroup>
      {picking ? <StartOptionSheet agent={agent} options={options} picking={picking} onClose={() => setPicking(null)} /> : null}
    </>
  )
}

// What a model-specific window is matched against, as on the desktop: everything the catalog says
// of the model, since the default one names the real model only in its description.
export function modelText(model: { id: string; label: string; description?: string | null } | null | undefined): string | null {
  return model ? [model.id, model.label, model.description].filter(Boolean).join(' ') : null
}

// A choice list hands back the string it showed; the mode is one of those offered.
function pickMode(modes: readonly ChatPermissionMode[], value: string, pick: (mode: ChatPermissionMode) => void): void {
  const mode = modes.find((each) => each === value)
  if (mode) pick(mode)
}

const styles = StyleSheet.create({
  section: { gap: space.sm },
  value: { maxWidth: 170 },
  // Bleeds to the screen edges so a chip cut off at the right reads as scrollable.
  agentScroll: { marginHorizontal: -space.lg },
  agents: { gap: space.sm, paddingHorizontal: space.lg },
  agent: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.pill, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 9 },
  agentName: { fontWeight: '600' }
})
