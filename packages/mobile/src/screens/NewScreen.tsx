import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { File as ExpoFile } from 'expo-file-system'
import { Brain, Cpu, Folder, GitBranch, Plus, ShieldCheck, X, Zap } from 'lucide-react-native'
import { MAX_CHAT_FILES, type AgentKind } from '@antumi/protocol'
import { AttachmentStrip, useAttachmentPicker } from '../components/attachment-picker'
import { ComposerInput, expandSaved, useSavedCommands } from '../components/ComposerInput'
import { AgentMark } from '../components/agent-mark'
import { ProjectsSheet, ProviderChoice, StartOptionSheet, modelText, startModeNote, useStartChoices, useStartOptions, type StartOptionKind } from '../components/pickers'
import { QuotaWarning, useNow } from '../components/quota'
import { ChoiceList, Sheet } from '../components/sheet'
import { Button, Chip, DRAG_DISMISSES_KEYBOARD, EmptyState, KeyboardLift, LinkBanner, Muted, SectionLabel, Segmented, confirmTap, tap, useKeyboardCovers } from '../components/ui'
import { t } from '../i18n'
import { agentName, effortName, folderName, modeName } from '../labels'
import { serviceTierName } from '../service-tier'
import { pop, push } from '../navigation'
import { exhaustedText } from '../quota-text'
import { createTask, isGitProject, startConversation, useSession } from '../session'
import { NEW_IMAGE_LIMIT, carriedAttachments, filesOffered, taskImageRefs, type NewImage, type NewKind, type PickedFile } from '../new-attachments'
import { newTaskMode, offersStartChoice, runModesOf, type NewTaskStart } from '../task-start'
import { radius, space, type, useTheme } from '../theme'

export type { NewKind }

// One sheet for starting a conversation or writing down a task, switched at its top: what to do,
// then where, by whom and how as chips, and the button that starts it. A task also has a title and
// whether it plans first.
// agent: the one to start with, where the computer has it ready.
export function NewScreen({ initial, agent: initialAgent }: { initial: NewKind; agent?: AgentKind }) {
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const keyboardOpen = useKeyboardCovers()
  const [kind, setKind] = useState<NewKind>(initial)
  const task = kind === 'task'
  const { projects, project, agents, agent, backend, setAgent, agentsFailed, retryAgents } = useStartChoices(initialAgent)
  // The primary first; until the user picks, the project the choices start on.
  const [chosen, setChosen] = useState<string[] | null>(null)
  const picked = useMemo(() => chosen ?? (project ? [project] : []), [chosen, project])
  const primary = picked[0] ?? null
  const saved = useSavedCommands(picked)
  const defaultPermissionMode = useSession((s) => s.defaultPermissionMode)
  const status = useSession((s) => s.status)
  const options = useStartOptions(agent, task ? {} : { defaultMode: defaultPermissionMode, backend })
  const [worktree, setWorktree] = useState(false)
  // What the computer said of each project; one it has not answered for yet counts as git, so the
  // choice does not flicker away while it is asked.
  const [git, setGit] = useState<Record<string, boolean>>({})
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [start, setStart] = useState<NewTaskStart>('plan')
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState<'projects' | 'agent' | StartOptionKind | null>(null)
  // Attached on either side; each carries what it takes (new-attachments.ts).
  const [attached, setAttached] = useState<{ images: NewImage[]; files: PickedFile[] }>({ images: [], files: [] })
  const latest = useRef(attached)
  latest.current = attached
  const supportsFiles = useSession((s) => Boolean(s.welcome?.features.includes('mobile-file-attachments') && s.welcome.features.includes('chat-references')))
  const offersFiles = filesOffered(kind, supportsFiles)
  const carried = carriedAttachments(kind, supportsFiles, attached.images, attached.files)
  const picker = useAttachmentPicker({
    images: {
      count: () => latest.current.images.length, max: NEW_IMAGE_LIMIT,
      add: (image) => setAttached((current) => current.images.length >= NEW_IMAGE_LIMIT || current.images.some((each) => each.id === image.id)
        ? current : { ...current, images: [...current.images, image] })
    },
    ...(offersFiles ? {
      files: {
        count: () => latest.current.files.length,
        add: async (file: PickedFile) => setAttached((current) => current.files.length >= MAX_CHAT_FILES || current.files.some((each) => each.uri === file.uri)
          ? current : { ...current, files: [...current.files, file] })
      }
    } : {})
  })
  const attachedSome = carried.images.length > 0 || carried.files.length > 0
  const browse = useSession((s) => s.welcome?.access === 'operate' && s.welcome.features.includes('mobile-project-folders'))
  const usage = useSession((s) => s.usage)
  const providers = useSession((s) => s.providers)
  const now = useNow()
  const exhausted = options?.modelProvider
    ? exhaustedText(providers.find((each) => each.id === options.modelProvider)?.planUsage, modelText(options.model), now)
    : agent ? exhaustedText(usage?.find((each) => each.agent === agent), modelText(options?.model), now) : null
  const unasked = task ? undefined : picked.find((path) => !(path in git))
  useEffect(() => {
    if (!unasked) return
    let live = true
    void isGitProject(unasked).then((answer) => {
      // Not knowing counts as git, and is not asked again.
      if (live) setGit((current) => ({ ...current, [unasked]: answer ?? true }))
    })
    return () => { live = false }
  }, [unasked])
  // Core lays out a worktree of every project, so each must be a git repo.
  const worktreeOffered = picked.length > 0 && picked.every((path) => git[path] !== false)
  const choice = options ? offersStartChoice(options.modes) : false
  // A task shows its mode only when it runs straight away; planning needs none.
  const modeShown = !task || (choice && start === 'run')
  const note = agent && options && modeShown ? startModeNote(agent, options) : null
  const ready = !picker.uploading && (task
    ? status === 'online' && primary !== null && agent !== null && title.trim() !== '' && !busy
    : status === 'online' && defaultPermissionMode !== undefined && primary !== null && agent !== null && options !== null && (text.trim() !== '' || attachedSome) && !busy)
  const submit = async () => {
    if (!ready || !agent || picker.busy()) return
    confirmTap()
    setBusy(true)
    if (task) {
      const created = await createTask({
        title: title.trim(), details: text.trim(), repos: picked, agent, ...options?.picked,
        ...(options ? { permissionMode: newTaskMode(start, options.modes, options.mode) } : {}),
        images: taskImageRefs(carried.images)
      })
      setBusy(false)
      if (created) {
        pop()
        push({ name: 'task', id: created.id })
      }
      return
    }
    if (!options) return setBusy(false)
    const id = await startConversation({
      agent, projectPaths: picked, worktree: worktree && worktreeOffered, text: expandSaved(text, saved) ?? text.trim(), images: carried.images.map((image) => image.id),
      files: carried.files.map((file) => ({ name: file.name, read: () => new ExpoFile(file.uri).bytes() })),
      permissionMode: options.mode, ...options.picked, ...(options.serviceTier ? { serviceTier: options.serviceTier } : {})
    })
    setBusy(false)
    if (id) {
      pop()
      push({ name: 'chat', id })
    }
  }
  const noProjects = projects?.length === 0 && (task || !browse)
  return (
    <View style={styles.root}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('close')} style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]} onPress={() => pop()} />
      <View style={[styles.sheet, { top: insets.top + space.md, backgroundColor: theme.surface }]}>
        <KeyboardLift>
          <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
          <View style={styles.head}>
            <Segmented choices={[{ value: 'conversation', label: t('tabConversations') }, { value: 'task', label: t('tabTasks') }]} value={kind} onChange={setKind} />
            <View style={styles.fill} />
            <Pressable accessibilityRole="button" accessibilityLabel={t('close')} hitSlop={8} onPress={() => { tap(); pop() }}
              style={({ pressed }) => [styles.close, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
              <X size={16} color={theme.textMuted} strokeWidth={2} />
            </Pressable>
          </View>
          <ScrollView style={styles.fill} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" keyboardDismissMode={DRAG_DISMISSES_KEYBOARD}>
            <LinkBanner />
            {noProjects ? <EmptyState icon={Folder} title={t('noRecentProjects')} /> : (
              <>
                {task ? (
                  <TextInput key="title" style={[styles.field, { backgroundColor: theme.raised, color: theme.text }]} placeholder={t('taskTitlePlaceholder')} placeholderTextColor={theme.text3}
                    accessibilityLabel={t('taskTitlePlaceholder')} value={title} onChangeText={setTitle} maxLength={200} autoFocus />
                ) : null}
                <View style={[styles.field, styles.box, { backgroundColor: theme.raised }]}>
                  {task ? (
                    <TextInput key="details" style={[styles.input, styles.multiline, { color: theme.text }]} placeholder={t('taskDetailsPlaceholder')} placeholderTextColor={theme.text3}
                      accessibilityLabel={t('taskDetailsPlaceholder')} value={text} onChangeText={setText} multiline />
                  ) : (
                    <ComposerInput key="message" agent={agent} projects={picked} saved={saved} provider={options?.modelProvider} mode={options?.mode}
                      style={[styles.input, styles.multiline, { color: theme.text }]} placeholder={t('whatToDo')} placeholderTextColor={theme.text3}
                      accessibilityLabel={t('whatToDo')} value={text} onChangeText={setText} multiline autoFocus />
                  )}
                  <AttachmentStrip images={carried.images} files={carried.files.map((file) => ({ key: file.uri, name: file.name, size: file.size }))} uploading={picker.uploading}
                    onRemoveImage={(id) => setAttached((current) => ({ ...current, images: current.images.filter((each) => each.id !== id) }))}
                    onRemoveFile={(uri) => setAttached((current) => ({ ...current, files: current.files.filter((each) => each.uri !== uri) }))} />
                  <Pressable accessibilityRole="button" accessibilityLabel={t(offersFiles ? 'addAttachment' : 'addImage')} disabled={picker.uploading} hitSlop={4}
                    onPress={() => { if (offersFiles) tap(); picker.open() }}
                    style={({ pressed }) => [styles.plus, { opacity: picker.uploading ? 0.5 : pressed ? 0.6 : 1 }]}>
                    <Plus size={20} color={theme.textMuted} strokeWidth={1.9} />
                  </Pressable>
                </View>
                <View style={styles.chips}>
                  <Chip icon={Folder} label={t('project')} value={primary ? folderName(primary) : '…'}
                    trailing={primary && picked.length > 1 ? <Text style={[type.caption, styles.more, { color: theme.text }]}>+{picked.length - 1}</Text> : undefined}
                    disabled={!projects} onPress={() => setSheet('projects')} />
                  {!task && worktreeOffered ? <Chip icon={GitBranch} value={t('newWorktree')} active={worktree} shrink={false} onPress={() => setWorktree(!worktree)} /> : null}
                  {/* The mark says what the chip is; a task's still says who will do it. */}
                  <Chip leading={agent ? <AgentMark agent={agent} size={14} color={theme.textMuted} /> : undefined} label={task ? t('assignee') : undefined}
                    value={agent ? agentName(agent) : '…'} spoken={`${t(task ? 'assignee' : 'agent')} ${agent ? agentName(agent) : '…'}`} onPress={() => setSheet('agent')} />
                  {agent && options ? <ProviderChoice chip agent={agent} value={options.modelProvider} onChange={options.pickProvider} /> : null}
                  {options && (options.loading || options.models.length > 0) ? (
                    <Chip icon={Cpu} label={t('chipModel')} value={options.model?.label ?? '…'} disabled={options.models.length === 0} onPress={() => setSheet('model')} />
                  ) : null}
                  {agent && options && modeShown ? <Chip icon={ShieldCheck} label={t('chipMode')} value={modeName(agent, options.mode)} onPress={() => setSheet('mode')} /> : null}
                  {options && options.efforts.length > 0 ? (
                    <Chip icon={Brain} label={t('chipEffort')} value={options.effort ? effortName(options.effort) : t('agentDefault')} onPress={() => setSheet('effort')} />
                  ) : null}
                  {!task && options?.serviceTiers ? (
                    <Chip icon={Zap} label={t('chipSpeed')} value={options.serviceTier ? serviceTierName(options.serviceTiers, options.serviceTier) : t('followDefault')} onPress={() => setSheet('serviceTier')} />
                  ) : null}
                </View>
                {agentsFailed ? <View style={styles.inline}><Muted>{t('agentsUnavailable')}</Muted><Button label={t('retry')} onPress={retryAgents} /></View>
                  : agents?.length === 0 ? <Muted>{t('noAgents')}</Muted> : null}
                {note?.text && note.tone !== 'muted' ? <Text style={[type.meta, { color: note.tone === 'danger' ? theme.danger : theme.waiting }]}>{note.text}</Text> : null}
                {!task && status === 'online' && defaultPermissionMode === undefined ? <Muted>{t('syncingPermissionMode')}</Muted> : null}
                {!task && worktree && worktreeOffered ? <Muted>{t(picked.length > 1 ? 'worktreesHint' : 'worktreeHint')}</Muted> : null}
                {!task && worktree && !worktreeOffered ? <Muted>{t('worktreeNeedsGit')}</Muted> : null}
                {task && choice ? (
                  <View style={styles.start}>
                    <SectionLabel title={t('startWay')} />
                    <Segmented wide choices={[{ value: 'plan', label: t('planFirst') }, { value: 'run', label: t('executeDirectly') }]} value={start} onChange={setStart} />
                    <Text style={[type.meta, styles.hint, { color: theme.text3 }]}>{t(start === 'plan' ? 'planFirstHint' : 'runDirectlyHint')}</Text>
                  </View>
                ) : null}
              </>
            )}
          </ScrollView>
          {noProjects ? null : (
            <View style={[styles.bottom, { borderTopColor: theme.border, paddingBottom: keyboardOpen ? space.sm : Math.max(insets.bottom, space.sm) + space.xs }]}>
              {exhausted ? <QuotaWarning text={exhausted} /> : null}
              <Button label={t(task ? 'createTask' : 'start')} kind="primary" wide busy={busy} disabled={!ready} onPress={() => void submit()} />
            </View>
          )}
        </KeyboardLift>
      </View>
      {picker.sheet}
      {sheet === 'projects' && projects ? <ProjectsSheet browse={!task && browse} projects={projects} picked={picked} onChange={setChosen} onClose={() => setSheet(null)} /> : null}
      {sheet === 'agent' ? (
        <Sheet title={t(task ? 'assignee' : 'agent')} onClose={() => setSheet(null)}>
          <ChoiceList choices={(agents ?? []).map((each) => ({ value: each, label: agentName(each) }))} current={agent}
            onPick={(value) => { const found = agents?.find((each) => each === value); if (found) setAgent(found); setSheet(null) }} />
        </Sheet>
      ) : null}
      {agent && options && (sheet === 'mode' || sheet === 'model' || sheet === 'effort' || sheet === 'serviceTier') ? (
        <StartOptionSheet agent={agent} options={options} picking={sheet} onClose={() => setSheet(null)} modes={task ? runModesOf(options.modes) : options.modes} />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  more: { fontWeight: '500', flexShrink: 0 },
  root: { flex: 1 },
  fill: { flex: 1 },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: radius.floating, borderTopRightRadius: radius.floating, overflow: 'hidden', paddingTop: 6 },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: radius.pill },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.sm, height: 52, paddingHorizontal: space.inset },
  close: { width: 30, height: 30, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: space.inset, paddingBottom: space.lg, gap: space.md },
  field: { borderRadius: radius.control, paddingHorizontal: 14, paddingVertical: space.md, fontSize: 15, lineHeight: 22 },
  input: { fontSize: 15, lineHeight: 22, padding: 0 },
  multiline: { minHeight: 96, maxHeight: 220, textAlignVertical: 'top' },
  box: { gap: space.sm, paddingBottom: space.xs },
  plus: { width: 36, height: 36, marginLeft: -6, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: space.xs },
  inline: { gap: space.sm },
  start: { gap: 6, paddingTop: space.xs },
  hint: { paddingHorizontal: 2 },
  bottom: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.inset, paddingTop: space.sm, gap: space.sm }
})
