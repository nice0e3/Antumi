import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, type TextInputProps } from 'react-native'
import type { AgentKind, ChatCommand, ChatPermissionMode, RpcResult } from '@antumi/protocol'
import { agentPicks, commandPicks, expandSaved, filePicks, placeSuggestion, rankPicks, savedCommands, squadPicks, triggerAt,
  type SavedCommand, type Suggestion } from '../../../harmony/entry/src/main/ets/model/mentions'
import { t } from '../i18n'
import { composerLookup, useSession } from '../session'
import { radius, space, type, useTheme } from '../theme'

export { expandSaved }

// Both phone keyboards insert the same plain text, including native @paths and team links.
const NO_COMMANDS: ChatCommand[] = []
const NO_SAVED: SavedCommand[] = []

export function useSavedCommands(projects: string[]) {
  const welcome = useSession((s) => s.welcome)
  const [result, setResult] = useState<{ rows: RpcResult<'chatCommands.list'>; welcome: typeof welcome } | null>(null)
  useEffect(() => {
    if (welcome?.access !== 'operate' || !welcome.features.includes('mobile-mentions')) return
    let live = true
    void composerLookup('chatCommands.list', {}).then((rows) => {
      if (live && rows) setResult({ rows, welcome })
    })
    return () => { live = false }
  }, [welcome])
  return useMemo(() => result && result.welcome === welcome ? savedCommands(result.rows, projects) : NO_SAVED, [result, welcome, projects])
}

type Props = TextInputProps & {
  id?: string
  agent: AgentKind | null
  projects: string[]
  provider?: string | null
  mode?: ChatPermissionMode
  commands?: ChatCommand[]
  saved: SavedCommand[]
  value: string
  onChangeText: (text: string) => void
}

export function ComposerInput({ id, agent, projects, provider, mode, commands = NO_COMMANDS, saved, value, onChangeText, ...props }: Props) {
  const theme = useTheme()
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const welcome = useSession((s) => s.welcome)
  const [caret, setCaret] = useState(value.length)
  const trigger = caret < 0 ? null : triggerAt(value, caret)
  const kind = trigger?.kind
  const query = kind === 'mention' ? trigger?.query : ''
  const enabled = welcome?.access === 'operate' && welcome.features.includes(id ? 'mobile-mentions' : 'mobile-draft-completions')
  // A streamed state update may replace command and project arrays while the user is typing.
  // Only a change to the actual lookup should restart the request.
  const key = JSON.stringify([id, agent, projects, provider, mode, kind, query])
  const [result, setResult] = useState<{ key: string; welcome: typeof welcome; rows: RpcResult<'mobile.draftCompletions'> } | null>(null)
  useEffect(() => {
    if (!enabled || !agent || query === undefined || query.length > 200 || (kind !== 'mention' && kind !== 'command')) return
    if (id && kind === 'command') return
    let live = true
    const lookup = async (): Promise<RpcResult<'mobile.draftCompletions'> | null> => {
      if (!id) {
        if (!mode || !projects.length) return null
        return composerLookup('mobile.draftCompletions', {
          kind, query, agent, projectPaths: projects, permissionMode: mode, ...(provider ? { modelProvider: provider } : {})
        })
      }
      const [agents, squads, files] = await Promise.all([
        welcome.features.includes('direct-agent-calls') ? composerLookup('agentCalls.targets', { id }) : null,
        welcome.features.includes('squad-calls') ? composerLookup('squadCalls.targets', { id }) : null,
        composerLookup('conversations.searchFiles', { id, query })
      ])
      return { agents: agents ?? [], squads: squads ?? [], files: files ?? [] }
    }
    const timer = setTimeout(() => { void lookup().then((rows) => {
      if (live && rows) setResult({ key, welcome, rows })
    }) }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [key, welcome, enabled])

  const rows = result?.key === key && result.welcome === welcome ? result.rows : null
  let picks: Suggestion[] = []
  if (enabled && agent && trigger) {
    if (kind === 'command') {
      const offered = id ? commands : rows?.commands ?? NO_COMMANDS
      picks = commandPicks(trigger, offered.map((row) => ({ ...row, skill: row.kind === 'skill' })), saved)
    } else if (rows) {
      const targets = agentPicks(rows.agents ?? null).concat(squadPicks(rows.squads ?? null))
      picks = rankPicks(targets, trigger.query).concat(filePicks(rows.files ?? null, agent, projects[0] ?? ''))
    }
  }

  const choose = (pick: Suggestion) => {
    if (!trigger) return
    const placed = placeSuggestion(value, trigger, pick)
    onChangeText(placed.text)
    setCaret(placed.caret)
    requestAnimationFrame(() => input.current?.setSelection(placed.caret, placed.caret))
  }
  return <>
    {trigger && picks.length > 0 ? <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled style={[styles.menu, { backgroundColor: theme.raised }]}>
      {picks.slice(0, 30).map((pick) => <Pressable key={JSON.stringify([pick.kind, pick.name, pick.text, pick.detail])} accessibilityRole="button" style={styles.row} onPress={() => choose(pick)}>
        <Text style={[type.secondary, { color: theme.text }]} numberOfLines={1}>{pick.kind === 'skill' ? pick.text : kind === 'command' ? `/${pick.name}` : pick.name}{pick.kind === 'skill' ? ` · ${t('composerSkill')}` : ''}</Text>
        {pick.detail ? <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={1}>{pick.detail}</Text> : null}
      </Pressable>)}
    </ScrollView> : null}
    <TextInput {...props} ref={input} value={value} onChangeText={onChangeText}
      onSelectionChange={({ nativeEvent: { selection } }) => setCaret(selection.start === selection.end ? selection.end : -1)} />
  </>
}

const styles = StyleSheet.create({
  menu: { maxHeight: 180, borderRadius: radius.md },
  row: { paddingHorizontal: space.md, paddingVertical: space.sm }
})
