import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert, ActivityIndicator, FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused } from '@react-navigation/native'
import { File as ExpoFile } from 'expo-file-system'
import { ArrowUp, ChevronLeft, Clock, MessageSquare, Plus, SlidersHorizontal, Square, Users, X, type LucideIcon } from 'lucide-react-native'
import { MAX_CHAT_FILES, MAX_CHAT_IMAGES, agentQuestionCallIds, chatItemKey, formatTokens, isSubagent, taskCallsToReview, type ChatContextUse, type ChatItem, type ChatOption, type Conversation } from '@antumi/protocol'
import {
  ApprovalDock, AssistantText, approvalTool, ChatFileCard, ChatImageView, ChatNotice, NoticeLine, ProjectRoots, QuestionDock, ReasoningLine, RequestLine, StagePill, StepsCard, ToolGroup, TurnEnd, UsageLimitLine, UserMessage,
  type Tool
} from '../components/chat'
import { AttachmentStrip, useAttachmentPicker } from '../components/attachment-picker'
import { ComposerChips } from '../components/composer-chips'
import { ComposerInput, expandSaved, useSavedCommands } from '../components/ComposerInput'
import { DelegationQuestions, HandedOutContext, HandedOutDocks, TaskReviews, useHandedOut } from '../components/handed-out'
import { ChoiceList, Sheet } from '../components/sheet'
import { Chip, DRAG_DISMISSES_KEYBOARD, EmptyState, KeyboardLift, Muted, Screen, confirmTap, tap, useKeyboardCovers } from '../components/ui'
import { t } from '../i18n'
import { ProviderChoice, useStartOptions } from '../components/pickers'
import { switchProvider } from '../session'
import { agentName, effortDetail, effortName, modeName, where } from '../labels'
import { serviceTierChoices, serviceTierName } from '../service-tier'
import { pop, push, useNavigation } from '../navigation'
import { canHandOff, canOperate, cancelQueued, EMPTY_DRAFT, interrupt, isCurrentPairing, loadOlder, releaseQueued, restoreDelivery, synchronizeDelivery, submitDraft, setDraft, setDraftText, setOption, unwatch, uploadFile, useSession, viewsOnly, watch } from '../session'
import { withDeliveries } from '../chat-deliveries'
import { composerBusy, turnRunning } from '../conversation-actions'
import { memberModeSwitchable, offeredPermissionModes, optionLocks } from '../conversation-options'
import { openRequest } from '../open-request'
import { showingConversation } from '../push'
import { bars, radius, space, type, useTheme } from '../theme'
import { composerAction, composerShape, draftEmpty, optionsEntry } from '../composer-state'
import { textWithoutUploadedFiles, uploadedFiles } from '../uploaded-files'
import { handOffable } from './HandoffScreen'

type StateItem = Extract<ChatItem, { kind: 'state' }>

type Row =
  | { key: string; kind: 'item'; item: ChatItem }
  // solo: a call shown on its own, never joined by the next (one that changed files, a subagent).
  | { key: string; kind: 'tools'; tools: Tool[]; solo: boolean }
  | { key: string; kind: 'working' }

// The stage's own state item says which modes, models and efforts it offers now.
function latestState(items: readonly ChatItem[]): StateItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'state') return item
  }
  return null
}

// Where the conversation runs, then how full its context is: by share of the window, or only the
// tokens where the agent reports no window. Tinted as it nears full, at the desktop's thresholds.
// A long place gives way; the context use always shows whole.
function Subtitle({ place, context }: { place: string; context: ChatContextUse | null }) {
  const theme = useTheme()
  const ratio = context?.window ? Math.min(1, context.used / context.window) : null
  const color = ratio === null || ratio < 0.6 ? theme.text3 : ratio < 0.85 ? theme.waiting : theme.danger
  return (
    <View style={styles.subtitle}>
      <Text style={[type.meta, styles.place, { color: theme.text3 }]} numberOfLines={1}>{place}</Text>
      {context ? (
        <Text style={[type.meta, { color: theme.text3 }]} numberOfLines={1}>
          {' · '}<Text style={{ color }}>{t('contextUse', { value: ratio === null ? formatTokens(context.used) : `${Math.round(ratio * 100)}%` })}</Text>
        </Text>
      ) : null}
    </View>
  )
}

function BarButton({ icon: Icon, label, onPress, size = 20 }: { icon: LucideIcon; label: string; onPress: () => void; size?: number }) {
  const theme = useTheme()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => { tap(); onPress() }}
      style={({ pressed }) => [styles.barButton, { backgroundColor: pressed ? theme.press : 'transparent' }]}>
      <Icon size={size} color={theme.text} strokeWidth={1.9} />
    </Pressable>
  )
}

// Back, the title over where it runs, and the conversation's own actions; the sides kept as wide as
// each other so the title stays centred.
function ChatBar({ title, subtitle, actions }: { title: string; subtitle: ReactNode; actions: { icon: LucideIcon; label: string; onPress: () => void }[] }) {
  const theme = useTheme()
  const side = Math.max(1, actions.length) * BAR_BUTTON
  return (
    <View style={styles.bar}>
      <View style={[styles.barSide, { width: side }]}><BarButton icon={ChevronLeft} size={24} label={t('back')} onPress={() => pop()} /></View>
      <View style={styles.barTitle}>
        <Text style={[styles.barTitleText, { color: theme.text }]} numberOfLines={1}>{title}</Text>
        {subtitle}
      </View>
      <View style={[styles.barSide, styles.barRight, { width: side }]}>
        {actions.map((action) => <BarButton key={action.label} {...action} />)}
      </View>
    </View>
  )
}

const BAR_BUTTON = 44
const NO_FEATURES: readonly string[] = []

// Chat items in reading order as rows: runs of tool calls become one, and the stage pill closes the
// turn while the agent is at it.
function rowsOf(items: readonly ChatItem[], working: boolean, docked: ChatItem | null): Row[] {
  const rows: Row[] = []
  for (const item of items) {
    // The open request is answered in the dock; the stream keeps it once it is.
    if (item.kind === 'state' || item === docked) continue
    const last = rows[rows.length - 1]
    if (item.kind === 'tool') {
      // A call with changes, a subagent or pictures stands alone, where nothing folds it away.
      const solo = item.diffs.length > 0 || isSubagent(item.name) || Boolean(item.images?.length)
      if (last?.kind === 'tools' && !last.solo && !solo) last.tools.push(item)
      else rows.push({ key: `tools:${chatItemKey(item)}`, kind: 'tools', tools: [item], solo })
      continue
    }
    rows.push({ key: chatItemKey(item), kind: 'item', item })
  }
  if (working) rows.push({ key: 'working', kind: 'working' })
  return rows
}

const ItemView = memo(function ItemView({ item, conversation }: { item: ChatItem; conversation: Conversation }) {
  switch (item.kind) {
    // Questions its members or tasks asked it read as a row, answered in its place where still open.
    case 'user': return agentQuestionCallIds(item).length > 0 ? <DelegationQuestions item={item} /> : <DeliveryMessage item={item} conversation={conversation} />
    case 'assistant': return <AssistantText text={item.text} />
    case 'reasoning': return <ReasoningLine item={item} />
    case 'approval':
    case 'question': return <RequestLine item={item} />
    case 'notice': return <ChatNotice item={item} conversationId={conversation.id} />
    case 'usageLimit': return <UsageLimitLine item={item} />
    case 'turn': return <TurnEnd item={item} agent={conversation.agent} />
    case 'todos': return <StepsCard item={item} />
    default: return null
  }
})

function DeliveryMessage({ item, conversation }: { item: Extract<ChatItem, { kind: 'user' }>; conversation: Conversation }) {
  const theme = useTheme()
  const delivery = useSession((s) => s.deliveries[conversation.id]?.find((each) => `u:${each.ref}` === item.id))
  return (
    <View style={styles.delivery}>
      <UserMessage item={item} agent={conversation.agent} />
      {delivery ? (
        <View style={styles.deliveryStatus}>
          {delivery.phase === 'sending' ? <ActivityIndicator size="small" color={theme.textMuted} /> : null}
          <Text style={[type.caption, styles.statusText, { color: delivery.phase === 'failed' ? theme.danger : theme.textMuted }]}>
            {t(delivery.phase === 'sending' ? 'messageSending' : delivery.phase === 'sent' ? 'messageSent' : delivery.uncertain ? 'messageFailed' : 'messageNotSent')}
            {delivery.error ? ` · ${delivery.error}` : ''}
          </Text>
          {delivery.phase === 'failed' && canOperate() ? <Pressable accessibilityRole="button" onPress={() => delivery.uncertain ? void synchronizeDelivery(conversation.id, delivery.ref) : restoreDelivery(conversation.id, delivery.ref)}><Text style={[type.caption, { color: theme.accent }]}>{t(delivery.uncertain ? 'syncDelivery' : 'restoreMessage')}</Text></Pressable> : null}
        </View>
      ) : item.delivery === 'undelivered' ? <Text style={[type.caption, { color: theme.danger, textAlign: 'right' }]}>{t('messageNotSent')}</Text> : null}
    </View>
  )
}

// Messages waiting for the turn to end, in a slim card tucked against the composer's top edge.
function QueuedMessages({ conversation, state, canInsert }: { conversation: Conversation; state: StateItem | null; canInsert: boolean }) {
  const theme = useTheme()
  const queue = state?.queue ?? []
  if (!queue.length) return null
  const acts = canOperate() && !conversation.parentConversationId
  return (
    <ScrollView style={[styles.queue, { backgroundColor: theme.raised }]} contentContainerStyle={styles.queueContent} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
      <View style={styles.queueHead}>
        <Clock size={13} color={theme.textMuted} />
        <Text style={[type.meta, { color: theme.textMuted }]}>{t('queuedTucked', { count: queue.length })}</Text>
      </View>
      {queue.map((entry) => {
        const text = textWithoutUploadedFiles(entry.text, entry.references)
        const files = uploadedFiles(entry.references)
        return (
          <View key={entry.ref} style={styles.queueEntry}>
            <View style={styles.deliveryText}>
              {text ? <Text style={[type.rowSub, { color: theme.text }]} numberOfLines={2}>{text}</Text> : null}
              {entry.images.length || files.length ? <View style={styles.attachments}>
                {entry.images.map((image) => <ChatImageView key={image.id} image={image} size={40} />)}
                {files.map((file) => <ChatFileCard key={file.path} file={file} width={180} />)}
              </View> : null}
              {entry.held ? <Text style={[type.meta, { color: theme.textMuted }]}>{t('queueHeld')}</Text> : null}
            </View>
            {acts ? <>
              {canInsert ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void releaseQueued(conversation.id, entry.ref, true)}><Text style={[type.meta, styles.strong, { color: theme.accent }]}>{t('insertNow')}</Text></Pressable> : null}
              {entry.held ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void releaseQueued(conversation.id, entry.ref)}><Text style={[type.meta, styles.strong, { color: theme.accent }]}>{t('send')}</Text></Pressable> : null}
              <Pressable accessibilityRole="button" accessibilityLabel={t('cancelQueued')} hitSlop={10} onPress={() => void cancelQueued(conversation.id, entry.ref)} style={styles.queueCancel}>
                <X size={14} color={theme.textMuted} />
              </Pressable>
            </> : null}
          </View>
        )
      })}
    </ScrollView>
  )
}

// The agent leads, for a handoff where the chat's agent is the user's to change; what the stage
// offers follows, once it has said.
function OptionsSheet({ conversation, state, handoff, onClose }: { conversation: Conversation; state: StateItem | null; handoff: boolean; onClose: () => void }) {
  const theme = useTheme()
  const { id, agent } = conversation
  const next = conversation.chatOptions
  // A session outlives its agent process: chat is there only while one is attached to answer.
  const live = conversation.chat !== null
  const pendingOptions = useStartOptions(conversation.providerChangePending ? agent : null, { modelProvider: conversation.modelProvider ?? null })
  const models = conversation.providerChangePending ? pendingOptions?.models ?? [] : state?.models ?? []
  // What the computer reports. No live agent, that is the next start's choices, which it answers
  // at once; a live one reports them with the state it sends, which takes a moment to come back.
  const reportedPermissionMode = (live ? state?.permissionMode : next?.permissionMode ?? state?.permissionMode) ?? null
  const reportedModelId = (conversation.providerChangePending ? next?.model : live ? state?.model : next?.model ?? state?.model) ?? null
  const reportedEffort = (conversation.providerChangePending ? next?.effort : live ? state?.effort : next?.effort ?? (next?.model && next.model !== state?.model ? null : state?.effort)) ?? null
  // Standard ('default') is what a model listing tiers runs at unless told otherwise.
  const reportedServiceTier = (live ? state?.serviceTier : next?.serviceTier ?? (next?.model && next.model !== state?.model ? null : state?.serviceTier)) ?? 'default'
  const features = useSession((s) => s.welcome?.features ?? NO_FEATURES)
  // A pick shows at once, then gives way as soon as the computer reports a new value, so a slow
  // agent confirmation does not read as a missed tap.
  const [picked, setPicked] = useState<Partial<Record<ChatOption, string>>>({})
  // A change may restart the agent; the rest wait for it rather than race it.
  const [saving, setSaving] = useState(0)
  useEffect(() => {
    setPicked((current) => {
      const rest = { ...current }
      let changed = false
      if (rest.permissionMode !== undefined && rest.permissionMode !== reportedPermissionMode) { delete rest.permissionMode; changed = true }
      if (rest.model !== undefined && rest.model !== reportedModelId) { delete rest.model; changed = true }
      if (rest.effort !== undefined && rest.effort !== reportedEffort) { delete rest.effort; changed = true }
      if (rest.serviceTier !== undefined && rest.serviceTier !== reportedServiceTier) { delete rest.serviceTier; changed = true }
      return changed ? rest : current
    })
  }, [reportedPermissionMode, reportedModelId, reportedEffort, reportedServiceTier])
  const permissionMode = picked.permissionMode ?? reportedPermissionMode
  const modelId = picked.model ?? reportedModelId
  const effort = picked.effort ?? reportedEffort
  const model = models.find((each) => each.id === modelId)
  const serviceTiers = conversation.providerChangePending ? null : serviceTierChoices(features, agent, Boolean(conversation.modelProvider), model)
  const serviceTier = picked.serviceTier ?? reportedServiceTier
  // What the computer refuses (a task or team sets them) or would only take later.
  const switching = saving > 0
  const memberMode = useSession((s) => memberModeSwitchable(conversation, s.welcome?.features ?? []))
  const locks = optionLocks(conversation, live, switching, memberMode)
  const modes = offeredPermissionModes(conversation, state?.permissionModes ?? [], memberMode)
  // The standing reason sits above the lists; a save in progress is said beside the title, so the
  // rows under the user's finger do not move while it lasts.
  const updating = switching || locks.note === 'optionsUpdating'
  const standing = optionLocks(conversation, live, false, memberMode).note
  const note = standing && standing !== 'optionsUpdating' ? t(standing) : null
  const pick = (option: ChatOption) => (value: string) => {
    setPicked((current) => ({ ...current, [option]: value }))
    setSaving((count) => count + 1)
    void setOption(id, option, value).then((saved) => {
      setSaving((count) => count - 1)
      // Refused: back to what the computer still reports. A newer pick for it stays.
      if (saved) return
      setPicked((current) => {
        if (current[option] !== value) return current
        const { [option]: _refused, ...rest } = current
        return rest
      })
    })
  }
  return (
    <Sheet title={t('options')} onClose={onClose} extra={updating ? <Text style={[type.meta, { color: theme.textMuted }]}>{t('optionsUpdating')}</Text> : undefined}>
      {handoff ? (
        <ChoiceList title={t('agent')} choices={[{ value: agent, label: agentName(agent), detail: t('handOffAction') }]} current={null}
          onPick={() => { onClose(); push({ name: 'handoff', id }) }} />
      ) : null}
      {note ? <Muted>{note}</Muted> : null}
      <ProviderChoice agent={agent} value={conversation.modelProvider ?? null}
        disabled={switching || Boolean(conversation.profile || conversation.helperOf || conversation.squadRunId || conversation.parentConversationId || conversation.workspaceReadOnly || conversation.discussionId || conversation.starting || conversation.archivedAt) || Boolean(conversation.sessionId && conversation.chat?.turn !== 'idle')}
        onChange={(provider) => Alert.alert(t('provider'), t('providerSwitchConfirm'), [{ text: t('back'), style: 'cancel' }, { text: t('switchProvider'), onPress: () => void switchProvider(id, provider) }])} />
      {state ? (
        <>
          <ChoiceList title={t('permissionMode')} choices={modes.map((mode) => ({ value: mode, label: modeName(agent, mode) }))} current={permissionMode} onPick={pick('permissionMode')} disabled={locks.permissionMode} />
          <ChoiceList title={t('model')} choices={models.map((each) => ({ value: each.id, label: each.label, detail: each.description }))} current={modelId} onPick={pick('model')} disabled={locks.model} />
          <ChoiceList title={t('effort')} choices={(model?.efforts ?? []).map((effort) => ({ value: effort, label: effortName(effort), detail: effortDetail(effort) }))} current={effort} onPick={pick('effort')} disabled={locks.model} />
          {serviceTiers ? <ChoiceList title={t('serviceTier')} choices={serviceTiers} current={serviceTier} onPick={pick('serviceTier')} disabled={locks.model} /> : null}
        </>
      ) : null}
    </Sheet>
  )
}

// Idle and empty, a one-line pill; in use, a box with the attachments, the field, and a row of the
// stage's model, mode and effort with send (or stop while the turn runs and nothing is written).
// onOptions: where the chat has an options sheet, which the composer is the only way to.
function Composer({ conversation, state, canInsert, onOptions, tucked }: { conversation: Conversation; state: StateItem | null; canInsert: boolean; onOptions?: () => void; tucked: boolean }) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const keyboardOpen = useKeyboardCovers()
  const { text, images, files = [] } = useSession((s) => s.drafts[conversation.id]) ?? EMPTY_DRAFT
  const supportsFiles = useSession((s) => Boolean(s.welcome?.features.includes('mobile-file-attachments') && s.welcome.features.includes('chat-references')))
  const saved = useSavedCommands(conversation.projectPaths)
  const setText = (next: string) => setDraftText(conversation.id, next)
  const [focused, setFocused] = useState(false)
  const picker = useAttachmentPicker({
    images: {
      count: () => useSession.getState().drafts[conversation.id]?.images.length ?? 0, max: MAX_CHAT_IMAGES,
      add: ({ id, width, height }) => setDraft(conversation.id, (draft) => draft.images.length >= MAX_CHAT_IMAGES || draft.images.some((image) => image.id === id)
        ? draft : { ...draft, images: [...draft.images, { id, width, height }] })
    },
    ...(supportsFiles ? {
      files: {
        count: () => useSession.getState().drafts[conversation.id]?.files?.length ?? 0,
        add: async (file, bytes, computer) => {
          const data = bytes ?? await new ExpoFile(file.uri).bytes()
          if (!isCurrentPairing(computer)) return
          const uploaded = await uploadFile(data, file.name, conversation.id, computer)
          if (!uploaded || !isCurrentPairing(computer)) return
          setDraft(conversation.id, (draft) => {
            const current = draft.files ?? []
            if (current.length >= MAX_CHAT_FILES || current.some((each) => each.path === uploaded.path)) return draft
            return { ...draft, files: [...current, uploaded] }
          })
        }
      }
    } : {})
  })
  const uploading = picker.uploading
  // Only the turn counts: an open delegation, or background work between two turns, leaves a message to start the next one.
  const running = composerBusy(conversation)
  const draft = { text, images: images.length, files: files.length, uploading }
  const shape = composerShape(draft, focused)
  const pill = shape === 'pill'
  const stop = composerAction(draft, running) === 'stop'
  const canSend = !draftEmpty(draft) && !uploading
  // Before an agent is live, the chips show what the next start will use, which the computer
  // answers at once; while one is, what it reports.
  const chosen = conversation.chatOptions
  const live = conversation.chat !== null
  const modelId = live ? state?.model : chosen?.model ?? state?.model
  const permissionMode = live ? state?.permissionMode : chosen?.permissionMode ?? state?.permissionMode
  // A model picked since takes its own default effort unless one was picked for it too.
  const effort = live ? state?.effort : chosen?.effort ?? (chosen?.model && chosen.model !== state?.model ? null : state?.effort)
  const serviceTier = live ? state?.serviceTier : chosen?.serviceTier ?? (chosen?.model && chosen.model !== state?.model ? null : state?.serviceTier)
  const features = useSession((s) => s.welcome?.features ?? NO_FEATURES)
  // A long model name ends short of the row, so the chip after it still shows.
  const chipWidth = Math.round(useWindowDimensions().width * 0.42)
  const modelLabel = state && modelId ? state.models.find((each) => each.id === modelId)?.label ?? modelId : null
  const chips = state ? [
    modelLabel ? { key: 'model', label: t('chipModel'), value: modelLabel } : null,
    permissionMode ? { key: 'mode', label: t('chipMode'), value: modeName(conversation.agent, permissionMode) } : null,
    effort ? { key: 'effort', label: t('chipEffort'), value: effortName(effort) } : null,
    // Only a faster or slower tier than Standard earns a chip, as the row is short.
    serviceTier && serviceTier !== 'default' ? { key: 'serviceTier', label: t('chipSpeed'),
      value: serviceTierName(serviceTierChoices(features, conversation.agent, Boolean(conversation.modelProvider), state.models.find((each) => each.id === modelId)), serviceTier) } : null
  ].filter((chip) => chip !== null) : []
  const entry = optionsEntry(shape, chips.length, onOptions !== undefined)
  const submit = (steer = false) => {
    if (picker.busy() || !canSend || (steer && !canInsert)) return
    confirmTap()
    submitDraft(conversation.id, expandSaved(text, saved) ?? undefined, steer)
  }
  const plus = (
    <Pressable key="plus" accessibilityRole="button" accessibilityLabel={t(supportsFiles ? 'addAttachment' : 'addImage')} disabled={uploading} hitSlop={4}
      onPress={() => { if (supportsFiles) tap(); picker.open() }}
      style={({ pressed }) => [styles.round, { opacity: uploading ? 0.5 : pressed ? 0.6 : 1 }]}>
      <Plus size={20} color={theme.textMuted} strokeWidth={1.9} />
    </Pressable>
  )
  const optionsButton = entry === 'button' && onOptions ? (
    <Pressable key="options" accessibilityRole="button" accessibilityLabel={t('options')} hitSlop={4} onPress={() => { tap(); onOptions() }}
      style={({ pressed }) => [styles.round, { opacity: pressed ? 0.6 : 1 }]}>
      <SlidersHorizontal size={18} color={theme.textMuted} strokeWidth={1.9} />
    </Pressable>
  ) : null
  const send = stop ? (
    <Pressable key="send" accessibilityRole="button" accessibilityLabel={t('interrupt')} onPress={() => { confirmTap(); void interrupt(conversation.id) }}
      style={({ pressed }) => [styles.round, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
      <Square size={12} color={theme.text} fill={theme.text} />
    </Pressable>
  ) : (
    <Pressable key="send" accessibilityRole="button" accessibilityLabel={t(running ? 'queueMessage' : 'send')} accessibilityState={{ disabled: !canSend }} disabled={!canSend} onPress={() => submit()}
      style={({ pressed }) => [styles.round, { backgroundColor: canSend ? theme.accent : theme.sunken, opacity: pressed ? 0.75 : 1 }]}>
      <ArrowUp size={19} color={canSend ? theme.accentText : theme.text3} strokeWidth={2.4} />
    </Pressable>
  )
  return (
    <View style={[styles.composerWrap, tucked && styles.composerTucked, { paddingBottom: keyboardOpen ? space.sm : Math.max(insets.bottom, space.sm) }]}>
      {/* Keys keep the field the same element as the pill grows into the box, so it keeps focus. */}
      <View style={[pill ? styles.pill : styles.box, { backgroundColor: theme.composer, borderColor: pill ? theme.border : theme.borderStrong }]}>
        {pill ? plus : null}
        {pill ? optionsButton : null}
        {!pill && (images.length > 0 || files.length > 0 || uploading) ? (
          <AttachmentStrip key="attachments" images={images} files={files.map((file) => ({ key: file.path, name: file.name, size: file.size }))} uploading={uploading}
            onRemoveImage={(id) => setDraft(conversation.id, (draft) => ({ ...draft, images: draft.images.filter((each) => each.id !== id) }))}
            onRemoveFile={(path) => setDraft(conversation.id, (draft) => ({ ...draft, files: (draft.files ?? []).filter((each) => each.path !== path) }))} />
        ) : null}
        <ComposerInput key="input" id={conversation.id} agent={conversation.agent} projects={conversation.projectPaths} commands={state?.commands} saved={saved}
          style={[type.body, pill ? styles.pillInput : styles.input, { color: theme.text }]}
          placeholder={running ? t('queuePlaceholder') : t('replyPlaceholder')}
          placeholderTextColor={theme.text3}
          value={text}
          onChangeText={setText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          multiline
        />
        {pill ? null : (
          <View key="actions" style={styles.actionRow}>
            {plus}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.flex} contentContainerStyle={styles.chipRow}>
              {onOptions && entry === 'chips' ? chips.map((chip) => <Chip key={chip.key} small shrink={false} maxWidth={chipWidth} label={chip.label} value={chip.value} onPress={onOptions} />) : null}
              {onOptions && entry === 'chip' ? <Chip small shrink={false} icon={SlidersHorizontal} value={t('options')} onPress={onOptions} /> : null}
            </ScrollView>
            {canInsert && canSend ? (
              <Pressable accessibilityRole="button" hitSlop={8} onPress={() => submit(true)} style={styles.insert}>
                <Text style={[type.rowSub, styles.strong, { color: theme.accent }]}>{t('insertNow')}</Text>
              </Pressable>
            ) : null}
            {send}
          </View>
        )}
        {pill ? send : null}
      </View>
      {picker.sheet}
    </View>
  )
}

// Back the way the user came when that was the caller's chat, rather than stacking it again.
function openCaller(id: string): void {
  const { stack } = useNavigation.getState()
  const below = stack[stack.length - 2]
  if (below?.name === 'chat' && below.id === id) pop()
  else if (below?.name === 'delegations' && below.id === id) {
    pop()
    pop()
  }
  else push({ name: 'chat', id })
}

export function ChatScreen({ id }: { id: string }) {
  const theme = useTheme()
  const conversation = useSession((s) => s.conversations[id])
  const chat = useSession((s) => s.chats[id])
  const status = useSession((s) => s.status)
  const delegationsSupported = useSession((s) => s.welcome?.features.includes('mobile-agent-calls') ?? false)
  const focused = useIsFocused()
  const locked = useSession((s) => s.locked)
  const [options, setOptions] = useState(false)
  // A native stack keeps the screens below the top mounted; watch and report only while shown.
  useEffect(() => {
    if (!focused || locked || status !== 'online') return
    void watch(id)
    return () => unwatch(id)
  }, [focused, id, locked, status])
  useEffect(() => {
    if (!focused || locked) return
    showingConversation(id)
    return () => showingConversation(null)
  }, [focused, id, locked])
  const deliveries = useSession((s) => s.deliveries[id])
  const items = useMemo(() => withDeliveries(chat?.items ?? [], deliveries ?? []), [chat?.items, deliveries])
  const request = useMemo(() => openRequest(items), [items])
  const state = useMemo(() => latestState(items), [items])
  const requestTool = useMemo(() => request?.kind === 'approval' ? approvalTool(items, request) : undefined, [items, request])
  // A question asked in passing leaves the agent at work.
  const working = conversation ? turnRunning(conversation) && (!request || (request.kind === 'question' && request.async === true)) : false
  const rows = useMemo(() => rowsOf(items, working, request).reverse(), [items, working, request])
  // A delegated member's chat hands nothing out of its own.
  const handedOut = useHandedOut(id, Boolean(conversation && !conversation.parentConversationId))
  const tasks = useSession((s) => s.tasks)
  const reviews = useMemo(() => taskCallsToReview(handedOut.tasks, tasks), [handedOut.tasks, tasks])
  if (!conversation) {
    // Opened from a push, the conversation arrives once the computer is reached.
    return <Screen title={t('appName')} onBack={() => pop()}><Muted>{t(status === 'connecting' ? 'connecting' : 'noConversations')}</Muted></Screen>
  }
  // A delegated member's chat is driven by its caller: here it is only read and its requests answered.
  const caller = conversation.parentConversationId ?? null
  const operate = canOperate()
  const turn = conversation.chat?.turn
  const canInsert = operate && status === 'online' && !caller && !conversation.squadRunId && state?.steerable === true &&
    (turn === 'running' || turn === 'awaiting') && !conversation.chat?.betweenTurns
  const handoff = canHandOff() && handOffable(conversation)
  // Offered once it has handed something out, as its members are followed while the chat is open.
  const delegations = delegationsSupported && !caller && !conversation.discussionId && !conversation.squadRunId && !conversation.helperOf && !conversation.routineId
    && (handedOut.calls.length > 0 || Boolean(conversation.delegation?.open))
  const optionsOffered = operate && !caller && Boolean(state || handoff)
  const queued = (state?.queue.length ?? 0) > 0
  return (
    <Screen
      title={conversation.title || where(conversation)}
      scroll={false}
      bar={<ChatBar title={conversation.title || where(conversation)}
        subtitle={<Subtitle place={where(conversation)} context={state?.context ?? conversation.context ?? null} />}
        actions={[
          ...(delegations ? [{ icon: Users, label: t('delegations'), onPress: () => push({ name: 'delegations', id }) }] : [])
        ]} />}
    >
      <ProjectRoots.Provider value={conversation.projectPaths}>
      <HandedOutContext.Provider value={handedOut}>
      <KeyboardLift>
        <View style={styles.chatRegion}>
          <FlatList
            inverted
            style={styles.chatList}
            keyboardDismissMode={DRAG_DISMISSES_KEYBOARD}
            keyboardShouldPersistTaps={reviews.length > 0 ? 'handled' : undefined}
            data={rows}
            keyExtractor={(row) => row.key}
            // A long chat opens on its newest screenful; older rows keep filling in as they scroll.
            initialNumToRender={10}
            maxToRenderPerBatch={8}
            windowSize={9}
            contentContainerStyle={[styles.list, rows.length === 0 && styles.grow]}
            ListHeaderComponent={reviews.length > 0 ? <TaskReviews key={id} reviews={reviews} /> : undefined}
            ListEmptyComponent={chat ? <View style={styles.flipped}><EmptyState icon={MessageSquare} title={t('noMessages')} /></View> : undefined}
            renderItem={({ item: row }) => (
              <View style={styles.rowGap}>
                {row.kind === 'tools' ? <ToolGroup tools={row.tools} />
                  : row.kind === 'working' ? <StagePill doing={conversation.chat?.doing?.title ?? null} startedAt={conversation.chat?.turnStartedAt ?? null} />
                  : <ItemView item={row.item} conversation={conversation} />}
              </View>
            )}
            ListFooterComponent={chat?.before || chat?.truncated ? (
              <View style={styles.top}>
                {chat.before ? <Pressable onPress={() => void loadOlder(id)} style={[styles.older, { backgroundColor: theme.raised }]}><Text style={[type.caption, { color: theme.text, fontWeight: '600' }]}>{t('loadOlder')}</Text></Pressable> : null}
                {chat.truncated ? <NoticeLine text={t('truncated')} tone="info" /> : null}
              </View>
            ) : undefined}
          />
          <HandedOutDocks id={conversation.id} handedOut={handedOut} hasReviews={reviews.length > 0} />
        </View>
        {request && request.kind === 'approval' ? <ApprovalDock key={request.requestId} item={request} tool={requestTool} conversation={conversation} /> : null}
        {request && request.kind === 'question' ? <QuestionDock key={request.requestId} item={request} conversation={conversation} /> : null}
        <ComposerChips conversation={conversation} items={items} state={state} watching={focused && !locked && status === 'online'} composes={operate && !caller} />
        <QueuedMessages conversation={conversation} state={state} canInsert={canInsert} />
        {caller ? (
          <Pressable accessibilityRole="button" onPress={() => { tap(); openCaller(caller) }} style={[styles.viewOnly, { borderTopColor: theme.border }]}>
            <Text style={[type.secondary, styles.link, { color: theme.accent }]}>{t('backToCaller')}</Text>
          </Pressable>
        ) : operate ? <Composer key={id} conversation={conversation} state={state} canInsert={canInsert} onOptions={optionsOffered ? () => setOptions(true) : undefined} tucked={queued} /> : viewsOnly() ? (
          <View style={[styles.viewOnly, { borderTopColor: theme.border }]}><Muted center>{t('viewOnly')}</Muted></View>
        ) : null}
      </KeyboardLift>
      </HandedOutContext.Provider>
      </ProjectRoots.Provider>
      {options && !caller && (state || handoff) ? <OptionsSheet conversation={conversation} state={state} handoff={handoff} onClose={() => setOptions(false)} /> : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  // The composer and its controls size first. The scrollable docks share what is left with the chat.
  chatRegion: { flex: 1, overflow: 'hidden' },
  chatList: { flex: 1, minHeight: '33%' },
  flex: { flex: 1 },
  strong: { fontWeight: '600' },
  subtitle: { flexDirection: 'row', maxWidth: '100%' },
  place: { flexShrink: 1 },
  bar: { height: bars.nav, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.sm, gap: space.xs },
  barSide: { flexDirection: 'row', alignItems: 'center' },
  barRight: { justifyContent: 'flex-end' },
  barButton: { width: BAR_BUTTON, height: BAR_BUTTON, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  barTitle: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: space.xs },
  barTitleText: { fontSize: 15, lineHeight: 20, fontWeight: '600', textAlign: 'center' },
  delivery: { gap: space.xs },
  deliveryStatus: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: space.sm },
  deliveryText: { flex: 1 },
  statusText: { flexShrink: 1 },
  queue: { maxHeight: 160, flexGrow: 0, marginHorizontal: 28, borderTopLeftRadius: 14, borderTopRightRadius: 14 },
  queueContent: { paddingHorizontal: space.md, paddingTop: 7, paddingBottom: space.sm, gap: 6 },
  queueHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  queueEntry: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  queueCancel: { padding: 2 },
  // Undoes the list's inversion, which on Android flips both axes (see VirtualizedList).
  flipped: { flex: 1, justifyContent: 'center', transform: Platform.OS === 'android' ? [{ scale: -1 }] : [{ scaleY: -1 }] },
  grow: { flexGrow: 1 },
  list: { paddingHorizontal: space.lg, paddingVertical: space.md },
  rowGap: { paddingVertical: 6 },
  top: { gap: space.sm, paddingBottom: space.md, alignItems: 'center' },
  older: { borderRadius: radius.pill, paddingHorizontal: space.lg, paddingVertical: space.sm },
  composerWrap: { paddingHorizontal: space.md, paddingTop: 6 },
  composerTucked: { paddingTop: 0 },
  pill: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: 6, borderRadius: radius.floating, borderWidth: StyleSheet.hairlineWidth },
  box: { borderRadius: radius.floating, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.md, paddingTop: 10, paddingBottom: space.sm, gap: space.sm },
  attachments: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pillInput: { flex: 1, maxHeight: 120, paddingHorizontal: 0, paddingVertical: space.sm },
  input: { maxHeight: 150, paddingHorizontal: space.xs, paddingVertical: 0 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginLeft: -6 },
  chipRow: { gap: 6, alignItems: 'center' },
  round: { width: 36, height: 36, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  insert: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space.xs },
  viewOnly: { borderTopWidth: StyleSheet.hairlineWidth, padding: space.lg },
  link: { textAlign: 'center', fontWeight: '600' }
})
