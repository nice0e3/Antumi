import { useMemo, useState } from 'react'
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { ClipboardList, Layers, ListChecks } from 'lucide-react-native'
import type { ChatItem, Conversation } from '@antumi/protocol'
import { checklistDone, checklistShown, currentStep } from '../agent-checklist'
import { backgroundStoppable, backgroundWork, stillStopping } from '../background-work'
import { composerBusy } from '../conversation-actions'
import { windowCrowded } from '../dock-fold'
import { handOverDraft, todoChipValue, todosTickable } from '../conversation-todos'
import { t } from '../i18n'
import { canOperate, EMPTY_DRAFT, setDraftText, stopBackgroundWork, useSession } from '../session'
import { space, type, useTheme } from '../theme'
import { BackgroundSheet } from './background-work'
import { ChecklistSteps, type Tool } from './chat'
import { TodoSheet, useConversationTodos } from './conversation-todos'
import { Sheet } from './sheet'
import { Card, Chip, useKeyboardHeight } from './ui'

type StateItem = Extract<ChatItem, { kind: 'state' }>

// What the conversation has going besides the chat, one chip each, in a row right above the
// composer: its to-dos, the agent's steps while it works, and what it left running in the
// background. The row is there only while one of them has something, and gives way when the
// keyboard leaves too little room. composes: this phone has the composer here.
export function ComposerChips({ conversation, items, state, watching, composes }: { conversation: Conversation; items: readonly ChatItem[]; state: StateItem | null; watching: boolean; composes: boolean }) {
  const theme = useTheme()
  const features = useSession((s) => s.welcome?.features ?? null)
  const { groups, tick } = useConversationTodos(conversation.id, watching)
  const [open, setOpen] = useState<'todos' | 'checklist' | 'background' | null>(null)
  const work = useMemo(() => backgroundWork(items), [items])
  // Kept here rather than in the sheet, so a stop still on its way outlasts the sheet closing.
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set())
  const stopping = useMemo(() => stillStopping(asked, work), [asked, work])
  const crowded = windowCrowded(useKeyboardHeight(), useWindowDimensions().height)
  const todos = state?.todos ?? []
  const checklist = checklistShown(todos, composerBusy(conversation))
  const hasTodos = groups.length > 0
  const tickable = todosTickable(features ?? [], canOperate())
  const step = currentStep(todos)
  const done = checklistDone(todos)
  // Not sent: the person reads it in the composer and sends it, as on the desktop.
  const handOver = tickable && composes ? (text: string) => {
    setOpen(null)
    setDraftText(conversation.id, handOverDraft((useSession.getState().drafts[conversation.id] ?? EMPTY_DRAFT).text, text))
  } : null
  const stop = (tool: Tool) => {
    setAsked((current) => new Set([...current, tool.id]))
    void stopBackgroundWork(conversation.id, tool.id).then((sent) => {
      if (!sent) setAsked((current) => new Set([...current].filter((id) => id !== tool.id)))
    })
  }
  return (
    <>
      {!crowded && (hasTodos || checklist || work.length > 0) ? (
        <View style={styles.row}>
          {hasTodos ? <Chip small shrink={false} icon={ClipboardList} label={t('todoList')} value={todoChipValue(groups)} onPress={() => setOpen('todos')} /> : null}
          {work.length > 0 ? <Chip small shrink={false} icon={Layers} label={t('background')} value={String(work.length)} onPress={() => setOpen('background')} /> : null}
          {checklist ? <Chip small icon={ListChecks} value={`${done}/${todos.length}${step ? ` · ${step}` : ''}`} spoken={step ? t('checklistChipStep', { done, total: todos.length, step }) : t('checklistChipLabel', { done, total: todos.length })} onPress={() => setOpen('checklist')} /> : null}
        </View>
      ) : null}
      {open === 'todos' ? <TodoSheet groups={groups} tick={tickable ? tick : null} onHandOver={handOver} onClose={() => setOpen(null)} /> : null}
      {open === 'background' ? <BackgroundSheet work={work} stoppable={backgroundStoppable(features ?? [], canOperate())} stopping={stopping} onStop={stop} onClose={() => setOpen(null)} /> : null}
      {open === 'checklist' ? (
        <Sheet title={t('checklistTitle')} onClose={() => setOpen(null)} extra={<Text style={[type.meta, { color: theme.text3 }]}>{done}/{todos.length}</Text>}>
          <Card><ChecklistSteps todos={todos} /></Card>
        </Sheet>
      ) : null}
    </>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.md, paddingTop: space.xs, overflow: 'hidden' }
})
