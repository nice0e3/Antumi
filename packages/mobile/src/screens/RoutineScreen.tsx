import { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { Clock, MessageSquare, Play } from 'lucide-react-native'
import { useReducedMotion } from 'react-native-reanimated'
import type { ScheduledRun } from '@antumi/protocol'
import { Sheet } from '../components/sheet'
import { Markdown } from '../components/markdown'
import { Button, EmptyState, ListGroup, ListRow, Muted, Screen } from '../components/ui'
import { t } from '../i18n'
import { pop } from '../navigation'
import { openRoutineConversation, routineRuns, runRoutineNow, useSession } from '../session'
import { runError, runStatus, runStatusLabel, runTime } from '../routines'
import { space, type, useTheme } from '../theme'

const PAGE = 30

export function RoutineScreen({ id }: { id: string }) {
  const theme = useTheme()
  const reduceMotion = useReducedMotion()
  const routine = useSession((state) => state.routines?.find((each) => each.id === id))
  const conversation = useSession((state) => routine?.conversationId ? state.conversations[routine.conversationId] : undefined)
  const online = useSession((state) => state.status === 'online')
  const welcome = useSession((state) => state.welcome)
  // A computer from before phones could start one reads as no such action, and does not show it.
  const runnable = useSession((state) => Boolean(state.welcome?.access === 'operate' && state.welcome.features.includes('mobile-routine-run')))
  const latest = routine?.lastRun
  // Subscribe to changes in the newest run without replacing pages just because another routine
  // changed. The request also belongs to this connection.
  const available = Boolean(routine)
  const request = useMemo(() => online && available ? { id } : null, [
    id, online, welcome, available, latest?.id, latest?.status, latest?.outcome, latest?.finishedAt, latest?.error, latest?.conversationId
  ])
  const [history, setHistory] = useState<{ owner: typeof request; runs: ScheduledRun[] | null; more: boolean }>()
  const [older, setOlder] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const requestRef = useRef(request)
  requestRef.current = request
  const shown = history?.owner === request ? history : undefined
  const selected = shown?.runs?.find((run) => run.id === selectedId)
  const error = selected ? runError(selected) : null
  const [reload, setReload] = useState(0)
  const [starting, setStarting] = useState(false)
  const latestStatus = latest ? runStatus(latest) : null
  const underWay = latestStatus === 'running' || latestStatus === 'starting' || latestStatus === 'awaiting'

  // One at a time: the request stays in flight until core answers, either way.
  const start = async () => {
    if (starting) return
    setStarting(true)
    try {
      await runRoutineNow(id)
    } finally {
      setStarting(false)
    }
  }

  useEffect(() => {
    if (!request) return
    let active = true
    void routineRuns(request.id, null, PAGE).then((runs) => {
      if (active && requestRef.current === request) setHistory({ owner: request, runs, more: runs?.length === PAGE })
    })
    return () => { active = false }
  }, [request, reload])

  const loadEarlier = async () => {
    const last = shown?.runs?.at(-1)
    if (older || !last || !request) return
    setOlder(true)
    try {
      const runs = await routineRuns(request.id, last.createdAt, PAGE)
      if (runs && requestRef.current === request) setHistory((current) => {
        if (current?.owner !== request || !current.runs) return current
        return { owner: request, runs: [...current.runs, ...runs], more: runs.length === PAGE }
      })
    } finally {
      setOlder(false)
    }
  }
  const open = (conversationId: string) => void openRoutineConversation(conversationId)

  // The bar cuts a long title: it is read in full, wrapping, at the top of the page.
  return <Screen title={routine ? t('routine') : t('routines')} onBack={() => pop()}
    subtitle={routine ? t(routine.conversationMode === 'reuse' ? 'routineReuseConversation' : 'routineNewConversation') : undefined}>
    {routine ? <Text style={[type.detailTitle, { color: theme.text }]} selectable>{routine.title}</Text> : null}
    {/* The page's main action; the computer refuses one while the last run is still going, so it is not offered then. */}
    {routine && online && runnable ? <Button kind="primary" wide icon={Play} label={t('routineRunOnce')} busy={starting} disabled={underWay} onPress={() => void start()} /> : null}
    {conversation ? <Button icon={MessageSquare} label={t('openConversation')} onPress={() => open(conversation.id)} /> : null}
    {!routine && online ? <Muted>{t('routineUnavailable')}</Muted> : null}
    {routine && request && !shown ? <Muted>{t('routineLoadingRuns')}</Muted> : null}
    {shown?.runs === null ? <>
      <Muted>{t('routineRunsFailed')}</Muted>
      <Button label={t('retry')} onPress={() => { setHistory(undefined); setReload((value) => value + 1) }} />
    </> : null}
    {shown?.runs?.length === 0 ? <EmptyState icon={Clock} title={t('routineNoRuns')} /> : null}
    {shown?.runs?.length ? <ListGroup title={t('routineRunHistory')}>
      {shown.runs.map((run) => {
        const status = runStatus(run)
        const conversationId = run.conversationId
        const detail = Boolean(run.result || (run.error && status !== 'skipped') || (conversationId && conversationId !== run.id))
        return <ListRow key={run.id} title={runTime(run)} subtitle={runStatusLabel(run)}
          subtitleTone={status === 'awaiting' ? 'waiting' : status === 'running' || status === 'starting' ? 'running' : status === 'failed' ? 'danger' : 'muted'}
          onPress={detail ? () => setSelectedId(run.id) : conversationId ? () => open(conversationId) : undefined} />
      })}
    </ListGroup> : null}
    {shown?.more ? <Button label={t('routineEarlierRuns')} busy={older} onPress={() => void loadEarlier()} /> : null}
    {selected ? <Sheet title={runTime(selected)} onClose={() => setSelectedId(null)} animationType={reduceMotion ? 'none' : 'slide'}>
      <Muted>{runStatusLabel(selected)}</Muted>
      {error ? <Text style={[type.secondary, { color: theme.textMuted }]} selectable>{error}</Text> : null}
      {selected.result ? <View style={{ gap: space.sm }}>
        <Text style={[type.rowTitle, { color: theme.text }]}>{t('routineRunResult')}</Text>
        <Markdown text={selected.result} />
      </View> : null}
      {selected.conversationId ? <Button icon={MessageSquare} label={t('openConversation')}
        onPress={() => { if (selected.conversationId) open(selected.conversationId) }} /> : null}
    </Sheet> : null}
  </Screen>
}
