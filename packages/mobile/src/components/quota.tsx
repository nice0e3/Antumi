import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { QUOTA_STALE_MS, newApiQuotaText, usageAccount, usageLevel, type AgentUsage, type ModelProvider, type ProviderPlanUsage, type UsageWindow } from '@antumi/protocol'
import { ago, locale, t } from '../i18n'
import { agentName } from '../labels'
import { hasPlanUsage, planErrorText, quotaProviders, quotaRows, resetText, usedText, windowName, type QuotaRow } from '../quota-text'
import { useSession } from '../session'
import { radius, space, type, useTheme, type Theme } from '../theme'
import { pop, push } from '../navigation'
import { AgentAvatar, Card, ListGroup, RowDivider, Screen, tap } from './ui'

// Each agent's usage limits on the computer: a row per agent or provider in the 我的 tab, opening a
// card per window on its own screen.

// Resets count down, so what is shown is redrawn as time passes; active false while nobody sees it.
export function useNow(intervalMs = 60_000, active = true): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, active])
  return now
}

// Yellow from 60% used, red from 80%, as on the desktop.
function toneColor(theme: Theme, usedPercent: number, normal: string): string {
  const level = usageLevel(usedPercent)
  return level === 'critical' ? theme.danger : level === 'warning' ? theme.waiting : normal
}

function WindowRow({ window, now }: { window: UsageWindow; now: number }) {
  const theme = useTheme()
  const color = toneColor(theme, window.usedPercent, theme.text)
  const reset = resetText(window, now)
  return (
    <View style={styles.window}>
      <View style={styles.windowHead}>
        <Text style={[type.secondary, { color: theme.text }]}>{windowName(window)}</Text>
        <Text style={[type.caption, styles.flex, { color: theme.text3 }]} numberOfLines={1}>{reset ? `· ${reset}` : ''}</Text>
        <Text style={[type.secondary, styles.percent, { color }]}>{usedText(window)}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: theme.raised }]}>
        <View style={[styles.fill, { width: `${Math.min(100, Math.max(2, window.usedPercent))}%`, backgroundColor: toneColor(theme, window.usedPercent, theme.success) }]} />
      </View>
    </View>
  )
}

function QuotaCard({ usage, now }: { usage: AgentUsage; now: number }) {
  const theme = useTheme()
  const stale = usage.status === 'error' || now - usage.updatedAt > QUOTA_STALE_MS
  return (
    <Card>
      <View style={styles.cardHead}>
        <AgentAvatar agent={usage.agent} size={28} />
        <Text style={[type.rowTitle, { color: theme.text }]} numberOfLines={1}>{agentName(usage.agent)}</Text>
        <Text style={[type.caption, styles.flex, { color: theme.textMuted }]} numberOfLines={1}>{[usage.account === 'default' ? null : usage.account, usage.plan].filter(Boolean).join(' · ')}</Text>
        {stale ? <Text style={[type.caption, { color: theme.text3 }]}>{t('quotaUpdated', { when: ago(usage.updatedAt, now) })}</Text> : null}
      </View>
      {usage.windows.map((window) => <WindowRow key={`${window.kind}:${window.model ?? ''}`} window={window} now={now} />)}
    </Card>
  )
}

function ProviderPlanCard({ provider, planUsage, now }: { provider: ModelProvider; planUsage: ProviderPlanUsage; now: number }) {
  const theme = useTheme()
  const stale = planUsage.status === 'error' || now - planUsage.updatedAt > QUOTA_STALE_MS
  const error = planErrorText(planUsage)
  return (
    <Card>
      <View style={styles.cardHead}>
        <Text style={[type.rowTitle, planUsage.plan ? styles.shrink : styles.flex, { color: theme.text }]} numberOfLines={1}>{provider.name}</Text>
        {planUsage.plan ? <Text style={[type.caption, styles.flex, { color: theme.textMuted }]} numberOfLines={1}>{planUsage.plan}</Text> : null}
        {stale && planUsage.windows.length > 0 ? <Text style={[type.caption, { color: theme.text3 }]}>{t('quotaUpdated', { when: ago(planUsage.updatedAt, now) })}</Text> : null}
      </View>
      {planUsage.windows.map((window) => <WindowRow key={`${window.kind}:${window.model ?? ''}`} window={window} now={now} />)}
      {error ? <Text style={[type.caption, { color: theme.danger }]}>{error}</Text> : null}
    </Card>
  )
}

// Every agent and provider the computer has a reading for.
export function QuotaCards({ usage, now, providers }: { usage: readonly AgentUsage[] | null; now: number; providers: readonly ModelProvider[] }) {
  const read = (usage ?? []).filter((each) => each.status !== 'signed-out' && each.windows.length > 0)
  const shownProviders = quotaProviders(providers)
  const theme = useTheme()
  return <>{read.map((each) => <QuotaCard key={`${each.agent}:${each.account ?? ''}`} usage={each} now={now} />)}
    {shownProviders.map((provider) => hasPlanUsage(provider)
      ? <ProviderPlanCard key={provider.id} provider={provider} planUsage={provider.planUsage} now={now} />
      : <Card key={provider.id}>
        <Text style={[type.rowTitle, { color: theme.text }]}>{provider.name}</Text>
        {newApiQuotaText(provider.newApiQuota, locale === 'zh').map((line) =>
          <Text key={line} style={[type.secondary, { color: theme.textMuted }]}>{line}</Text>)}
      </Card>)}</>
}

// One line per agent account or provider, by its tightest window; each opens its full reading.
export function QuotaRows({ title, now }: { title: string; now: number }) {
  const usage = useSession((s) => s.usage)
  const providers = useSession((s) => s.providers)
  const rows = quotaRows(usage, providers, now)
  if (rows.length === 0) return null
  return <ListGroup title={title}>{rows.map((row) => <QuotaLine key={row.target} row={row} now={now} />)}</ListGroup>
}

function QuotaLine({ row, now }: { row: QuotaRow; now: number }) {
  const theme = useTheme()
  const window = row.window
  const reset = window ? resetText(window, now, true) : ''
  const detail = window ? [windowName(window), reset].filter(Boolean).join(' · ') : row.lines.join(' · ')
  return (
    <Pressable accessibilityRole="button" onPress={() => { tap(); push({ name: 'quota', target: row.target }) }}
      style={({ pressed }) => [styles.line, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <RowDivider inset={LINE_PADDING} />
      <View style={styles.cardHead}>
        <Text style={[type.rowTitle, styles.flex, { color: theme.text }]} numberOfLines={1}>{row.name}</Text>
        {window ? <Text style={[type.rowSub, styles.percent, { color: toneColor(theme, window.usedPercent, theme.text) }]}>{Math.round(Math.min(100, window.usedPercent))}%</Text> : null}
      </View>
      {window ? (
        <View style={[styles.thin, { backgroundColor: theme.raised }]}>
          <View style={[styles.thinFill, { width: `${Math.min(100, Math.max(2, window.usedPercent))}%`, backgroundColor: toneColor(theme, window.usedPercent, theme.text) }]} />
        </View>
      ) : null}
      {detail ? <Text style={[type.meta, { color: theme.text3 }]} numberOfLines={2}>{detail}</Text> : null}
      {row.error ? <Text style={[type.meta, { color: theme.danger }]}>{row.error}</Text> : null}
    </Pressable>
  )
}

const LINE_PADDING = 14

export function QuotaScreen({ target }: { target: string }) {
  const usage = useSession((s) => s.usage)
  const now = useNow()
  const providers = quotaProviders(useSession((s) => s.providers)).filter((p) => 'provider/' + p.id === target)
  return <Screen title={t('quota')} onBack={() => pop()}>
    <QuotaCards usage={usage?.filter((row) => [row.agent, usageAccount(row)].join('/') === target) ?? []} now={now} providers={providers} />
  </Screen>
}

export function QuotaWarning({ text }: { text: string }) {
  const theme = useTheme()
  return (
    <View style={[styles.warning, { backgroundColor: theme.dangerSoft }]} accessibilityLiveRegion="polite">
      <Text style={[type.secondary, { color: theme.danger }]}>{text}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  shrink: { flexShrink: 1 },
  percent: { fontWeight: '600' },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  window: { gap: 7 },
  windowHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  track: { height: 5, borderRadius: radius.pill, overflow: 'hidden' },
  fill: { height: 5, borderRadius: radius.pill },
  line: { paddingHorizontal: LINE_PADDING, paddingVertical: 10, gap: 6, minHeight: 52 },
  thin: { height: 4, borderRadius: radius.pill, overflow: 'hidden' },
  thinFill: { height: 4, borderRadius: radius.pill },
  warning: { borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm }
})
