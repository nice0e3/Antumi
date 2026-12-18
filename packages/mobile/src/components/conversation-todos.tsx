import { useEffect, useMemo, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import type { TodoGroup, TodoItem } from '@antumi/protocol'
import { addCheck, doneTodoCount, openSections, openTodoCount, todoGroupDone, todoSide, withChecks, type TodoCheck, type TodoSection, type TodoSide } from '../conversation-todos'
import { t } from '../i18n'
import { checkTodo, watchTodos } from '../session'
import { radius, space, type, useTheme } from '../theme'
import { Sheet } from './sheet'
import { Muted, SectionLabel, Segmented, tap } from './ui'

// The conversation's to-dos while its chat is shown, with the user's ticks showing at once and then
// following the computer's answer; a refused tick goes back, and the notice says why.
export function useConversationTodos(id: string, watching: boolean): { groups: TodoGroup[]; tick: (check: TodoCheck) => void } {
  const [listed, setListed] = useState<TodoGroup[]>([])
  const [checks, setChecks] = useState<TodoCheck[]>([])
  useEffect(() => watching ? watchTodos(id, setListed) : undefined, [id, watching])
  const groups = useMemo(() => withChecks(listed, checks), [listed, checks])
  const tick = (check: TodoCheck) => {
    setChecks((current) => addCheck(current, check))
    void checkTodo(id, check.groupId, check.itemId, check.done).then((answer) => {
      if (answer) setListed(answer)
      setChecks((current) => current.filter((each) => each !== check))
    })
  }
  return { groups, tick }
}

function Box({ done, label, onPress, small = false }: { done: boolean; label: string; onPress: (() => void) | null; small?: boolean }) {
  const theme = useTheme()
  const size = small ? 18 : 20
  return (
    <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked: done, disabled: !onPress }} disabled={!onPress} hitSlop={10}
      onPress={onPress ? () => { tap(); onPress() } : undefined}
      style={[styles.box, { width: size, height: size, borderColor: done ? theme.accent : theme.borderStrong, backgroundColor: done ? theme.accent : 'transparent', opacity: onPress ? 1 : 0.5 }]}>
      {done ? <Check size={small ? 12 : 14} color={theme.accentText} strokeWidth={3} /> : null}
    </Pressable>
  )
}

function ItemRow({ group, item, tick, onHandOver }: { group: TodoGroup; item: TodoItem; tick: ((check: TodoCheck) => void) | null; onHandOver: ((text: string) => void) | null }) {
  const theme = useTheme()
  return (
    <View style={[styles.item, item.done && styles.faded]}>
      <Box small done={item.done} label={t(item.done ? 'todoMarkUndone' : 'todoMarkDone')}
        onPress={tick ? () => tick({ groupId: group.id, itemId: item.id, done: !item.done }) : null} />
      <Text style={[type.secondary, styles.flex, { color: item.done ? theme.text3 : theme.text }, item.done && styles.strike]}>{item.text}</Text>
      {onHandOver ? (
        <Pressable accessibilityRole="button" accessibilityLabel={t('todoHandOverItem', { text: item.text })} hitSlop={8} onPress={() => { tap(); onHandOver(item.text) }}
          style={({ pressed }) => [styles.handOver, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
          <Text style={[type.meta, { color: theme.accent, fontWeight: '600' }]}>{t('todoHandOver')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

function GroupHeading({ group }: { group: TodoGroup }) {
  const theme = useTheme()
  return (
    <View>
      <Text style={[type.secondary, styles.strong, { color: theme.text }]}>{group.title}</Text>
      {group.note ? <Text style={[type.meta, { color: theme.textMuted }]}>{group.note}</Text> : null}
    </View>
  )
}

// One section of the open side: its groups as plain sub-headings, the items under each. The section
// says whose they are, so items carry no tag, and there is no whole-group box: a group can sit in
// both sections, and ticking it would tick the other's items too.
function OpenSection({ section, tick, onHandOver }: { section: TodoSection; tick: ((check: TodoCheck) => void) | null; onHandOver: ((text: string) => void) | null }) {
  const theme = useTheme()
  return (
    <View style={styles.section}>
      <SectionLabel title={t(section.owner === 'agent' ? 'todoAgentCanDo' : 'todoNeedsYou')} count={section.count} />
      <View style={[styles.card, { backgroundColor: theme.surface }]}>
        {section.views.map(({ group, items }) => (
          <View key={group.id} style={styles.group}>
            <GroupHeading group={group} />
            {items.map((item) => <ItemRow key={item.id} group={group} item={item} tick={tick} onHandOver={section.owner === 'agent' ? onHandOver : null} />)}
          </View>
        ))}
      </View>
    </View>
  )
}

// A group's ticked items. Unticking the whole group is offered only when all of it is here, so the
// box never reaches items this side does not show.
function DoneGroup({ group, items, tick }: { group: TodoGroup; items: readonly TodoItem[]; tick: ((check: TodoCheck) => void) | null }) {
  const theme = useTheme()
  const whole = todoGroupDone(group)
  return (
    <View style={[styles.card, { backgroundColor: theme.surface }]}>
      <View style={styles.head}>
        {whole ? <Box done label={t('todoGroupMarkUndone', { title: group.title })} onPress={tick ? () => tick({ groupId: group.id, itemId: null, done: false }) : null} /> : null}
        <View style={styles.flex}>
          <Text style={[type.rowTitle, styles.strong, { color: theme.text3 }]}>{group.title}</Text>
          {group.note ? <Text style={[type.meta, { color: theme.textMuted }]}>{group.note}</Text> : null}
        </View>
        <Text style={[type.meta, { color: theme.text3 }]}>{group.items.filter((item) => item.done).length}/{group.items.length}</Text>
      </View>
      {items.map((item) => <ItemRow key={item.id} group={group} item={item} tick={tick} onHandOver={null} />)}
    </View>
  )
}

// What is left and what is ticked, a side at a time. tick is null on a phone that only views;
// onHandOver is null where this phone cannot write to the conversation.
export function TodoSheet({ groups, tick, onHandOver, onClose }: { groups: readonly TodoGroup[]; tick: ((check: TodoCheck) => void) | null; onHandOver: ((text: string) => void) | null; onClose: () => void }) {
  const [side, setSide] = useState<TodoSide>('open')
  const sections = side === 'open' ? openSections(groups) : []
  const done = side === 'done' ? todoSide(groups, 'done') : []
  const empty = side === 'open' ? sections.length === 0 : done.length === 0
  return (
    <Sheet title={t('todoList')} onClose={onClose}>
      <Segmented wide value={side} onChange={setSide} choices={[
        { value: 'open', label: t('todosOpenSide', { count: openTodoCount(groups) }) },
        { value: 'done', label: t('todosDoneSide', { count: doneTodoCount(groups) }) }
      ]} />
      {tick ? null : <Muted>{t('todosViewOnly')}</Muted>}
      {empty ? <Muted center>{t(side === 'done' ? 'todosNoneDone' : 'todosNoneLeft')}</Muted> : null}
      {sections.map((section) => <OpenSection key={section.owner} section={section} tick={tick} onHandOver={onHandOver} />)}
      {done.map(({ group, items }) => <DoneGroup key={group.id} group={group} items={items} tick={tick} />)}
      <Muted center>{t('todosEditOnComputer')}</Muted>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  strong: { fontWeight: '600' },
  faded: { opacity: 0.75 },
  strike: { textDecorationLine: 'line-through' },
  card: { borderRadius: radius.group, padding: 14, gap: space.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  section: { gap: space.xs },
  group: { gap: space.sm },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingLeft: space.xs },
  box: { borderRadius: 6, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  handOver: { borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 2 }
})
