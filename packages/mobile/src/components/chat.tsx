import { Fragment, createContext, memo, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { useReducedMotion } from 'react-native-reanimated'
import { ActivityIndicator, Animated, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type ScrollViewProps } from 'react-native'
import {
  Brain, ChevronDown, ChevronRight, ChevronUp, CircleAlert, CircleCheck, CircleX, Clock, FilePen, FileText, Gauge, Globe, Hand, Info, ListChecks, RotateCcw, Search, Shield, Terminal, Users, Wrench,
  type LucideIcon
} from 'lucide-react-native'
import {
  CONTEXT_COMPACTED, agentDescriptor, agentResultCallIds, browserToolKind, commandExitCode, deliveredResults, diffCounts, formatTokens, isCommandTool, isPlanApproval, isPreviewTool, isSubagent,
  isTerminalRunTool, parseHandoffMessage, parseQuotes, shouldShowTurnPerformance, subagentBrief, terminalToolKind, toolDisplayStatus, toolRunStatus, withoutMessageNotes,
  type AgentKind, type ChatDecision, type ChatTodo, type ChatDiff, type ChatImage, type ChatItem, type ChatPermissionMode, type ChatQuestion, type Conversation
} from '@antumi/protocol'
import { readableNotice, turnMetricValues, turnPerformanceText, turnRequestLines, turnText, usageLimitText, workedFor } from '../chat-text'
import { parseDiffLines } from '../diff-lines'
import { dockFolded } from '../dock-fold'
import { strings, t } from '../i18n'
import { agentName, isCommandRequest, modeName, relativePath } from '../labels'
import { canOperate, computerOf, discardImageUri, imageUri, respond, retryTurn, useSession, viewsOnly } from '../session'
import { runSummary, toolDetail, toolLabel } from '../tool-labels'
import { mono, radius, space, type, useTheme } from '../theme'
import { elapsed } from '../conversation-rows'
import { ImageViewer } from './image-viewer'
import { CommandBlock } from './command-block'
import { Markdown } from './markdown'
import { KeyboardController } from 'react-native-keyboard-controller'
import { Button, confirmTap, tap, useKeyboardHeight } from './ui'
import { useNow } from './quota'
import { StatusGlyph } from './status-glyph'
import { fileSizeLabel, textWithoutUploadedFiles, uploadedFiles, type UploadedFile } from '../uploaded-files'
import { messageBlocks } from '../message-quotes'

// The conversation's project folders, so paths in the chat read from there.
export const ProjectRoots = createContext<readonly string[]>([])

function useRelative(): (text: string) => string {
  const roots = useContext(ProjectRoots)
  return (text) => relativePath(text, roots)
}

export type Approval = Extract<ChatItem, { kind: 'approval' }>
export type Question = Extract<ChatItem, { kind: 'question' }>
export type Tool = Extract<ChatItem, { kind: 'tool' }>

export function ChatImageView({ image, size }: { image: ChatImage; size?: number }) {
  const theme = useTheme()
  const status = useSession((state) => state.status)
  const computer = useSession((state) => state.current)
  const pairedAt = useSession((state) => computerOf(state)?.pairedAt)
  const key = computer + '/' + pairedAt + '/' + image.id
  const [result, setResult] = useState<{ key: string; status: typeof status; uri: string | null } | null>(null)
  const [retry, setRetry] = useState(0)
  const [viewing, setViewing] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void imageUri(image.id).then((uri) => { if (live) setResult({ key, status, uri }) })
    return () => { live = false }
  }, [key, image.id, status, retry])
  const uri = result?.key === key ? result.uri : null
  const failed = !uri && result?.key === key && result.status === status && status !== 'connecting'
  const open = () => {
    if (uri) setViewing(key)
    else if (failed) {
      setResult(null)
      setRetry((count) => count + 1)
    }
  }
  const width = size ?? Math.min(220, image.width)
  const height = size ?? (width * image.height) / image.width
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={t(failed ? 'retryImage' : 'viewImage')} disabled={!uri && !failed} onPress={open} style={[styles.image, { width, height, backgroundColor: theme.raised }]}>
        {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => {
          discardImageUri(image.id, uri)
          setResult({ key, status, uri: null })
          setViewing(null)
        }} /> : failed ? <>
          <RotateCcw size={18} color={theme.textMuted} />
          {width >= 120 ? <Text style={[type.caption, { color: theme.textMuted }]}>{t('retry')}</Text> : null}
        </> : <ActivityIndicator color={theme.text3} />}
      </Pressable>
      {viewing === key && uri ? <ImageViewer uri={uri} width={image.width} height={image.height} onClose={() => setViewing(null)} /> : null}
    </>
  )
}

export function ChatFileCard({ file, width = 220 }: { file: UploadedFile; width?: number }) {
  const theme = useTheme()
  return (
    <View style={[styles.fileCard, { width, backgroundColor: theme.raised, borderColor: theme.border }]}>
      <View style={[styles.fileIcon, { backgroundColor: theme.surface }]}><FileText size={16} color={theme.textMuted} /></View>
      <View style={styles.flex}>
        <Text style={[type.secondary, { color: theme.text }]} numberOfLines={1}>{file.name}</Text>
        <Text style={[type.caption, { color: theme.textMuted }]}>{fileSizeLabel(file.size)}</Text>
      </View>
    </View>
  )
}

// What the user said, as they said it: a handoff's own note, the quotes it opens with as cards,
// and the rest in the bubble. Results core brings back from delegations read as their own card.
export const UserMessage = memo(function UserMessage({ item, agent }: { item: Extract<ChatItem, { kind: 'user' }>; agent: AgentKind }) {
  const theme = useTheme()
  if (agentResultCallIds(item).length > 0) return <DelegationResults item={item} />
  const files = uploadedFiles(item.references)
  const written = textWithoutUploadedFiles(item.text, item.references)
  const handoff = parseHandoffMessage(written)
  const said = handoff ? handoff.note || t('handoffNoNote', { agent: agentName(agent) }) : withoutMessageNotes(written)
  const { quotes, body } = parseQuotes(said)
  const label = handoff ? t('handoff') : item.steer ? t('steer') : null
  return (
    <View style={styles.userRow}>
      {item.images.length > 0 ? <View style={styles.userImages}>{item.images.map((image) => <ChatImageView key={image.id} image={image} />)}</View> : null}
      {files.length > 0 ? <View style={styles.userFiles}>{files.map((file) => <ChatFileCard key={file.path} file={file} />)}</View> : null}
      {label ? <Text style={[type.micro, { color: theme.text3 }]}>{label}</Text> : null}
      {quotes.map((quote, index) => (
        <View key={index} style={[styles.quote, { backgroundColor: theme.raised, borderLeftColor: theme.borderStrong }]}>
          <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={4}>{quote.text}</Text>
          {quote.note ? <Text style={[type.secondary, { color: theme.text }]}>{quote.note}</Text> : null}
        </View>
      ))}
      {body ? (
        <View style={[styles.bubble, styles.bubbleBlocks, { backgroundColor: theme.userBubble }]}>
          {messageBlocks(body).map((block, index) => block.kind === 'quote' ? (
            <View key={index} style={[styles.bubbleQuote, { borderLeftColor: theme.borderStrong }]}>
              <Text selectable style={[type.secondary, { color: theme.textMuted }]}>{block.text}</Text>
            </View>
          ) : <Text key={index} selectable style={[type.body, { color: theme.text }]}>{block.text}</Text>)}
        </View>
      ) : null}
    </View>
  )
})

// What delegated agents sent back, folded to one line: each one's name, how it ended and its report.
function DelegationResults({ item }: { item: Extract<ChatItem, { kind: 'user' }> }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const count = agentResultCallIds(item).length
  const results = deliveredResults(item.text)
  const states: Record<string, string> = strings.delegationStates
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={styles.stepRow}>
        <View style={styles.glyph}><Users size={16} color={theme.text3} strokeWidth={1.9} /></View>
        <Text style={[type.secondary, styles.stepText, { color: theme.textMuted }]} numberOfLines={1}>{count > 1 ? t('delegationsReceived', { count }) : t('delegationReceived')}</Text>
        {open ? <ChevronDown size={14} color={theme.text3} /> : <ChevronRight size={14} color={theme.text3} />}
      </Pressable>
      {open ? (
        <View style={styles.toolBody}>
          {results.length === 0 ? <Markdown text={item.text} /> : results.map((result) => (
            <View key={result.callId} style={styles.section}>
              <Text style={[type.caption, styles.stepName, { color: theme.textMuted }]}>{[result.name, states[result.state] ?? result.state].join(' · ')}</Text>
              {result.result || result.error ? <Markdown text={result.result ?? result.error ?? ''} /> : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  )
}

function toolIcon(tool: Tool): LucideIcon {
  if (isSubagent(tool.name)) return Users
  if (isCommandTool(tool.name) || isTerminalRunTool(tool.name) || terminalToolKind(tool.name)) return Terminal
  if (tool.diffs.length > 0) return FilePen
  if (browserToolKind(tool.name) || isPreviewTool(tool.name)) return Globe
  const name = tool.name.toLowerCase()
  if (/edit|write|patch|filechange|delete|move/.test(name)) return FilePen
  if (/todo/.test(name)) return ListChecks
  if (/grep|glob|search|find/.test(name)) return Search
  if (/web|fetch|browser|navigate/.test(name)) return Globe
  if (/read|view|open/.test(name)) return FileText
  return Wrench
}

// A long text cut where the phone stops showing it, saying how much is left.
function cut(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n${t('moreCharacters', { count: text.length - limit })}` : text
}

const DIFF_LINES = 300

// One file's change, as unified-diff lines on their colours; long lines scroll sideways.
function DiffView({ diff }: { diff: ChatDiff }) {
  const theme = useTheme()
  const relative = useRelative()
  const lines = parseDiffLines(diff.patch)
  const shown = lines.slice(0, DIFF_LINES)
  const change = diff.change === 'add' ? `${t('newFile')} ` : diff.change === 'delete' ? `${t('deletedFile')} ` : ''
  return (
    <View style={[styles.diff, { backgroundColor: theme.codeBg }]}>
      <Text style={[type.caption, styles.stepName, { color: theme.textMuted }]} numberOfLines={1}>{change}{relative(diff.path)}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <View>
          {shown.map((line, index) => {
            const added = line.kind === 'added'
            const removed = line.kind === 'removed'
            const hunk = line.kind === 'hunk'
            return (
              <Text key={index} style={[styles.outputText, {
                color: added ? theme.success : removed ? theme.danger : hunk ? theme.text3 : theme.textMuted,
                backgroundColor: added ? theme.successSoft : removed ? theme.dangerSoft : 'transparent'
              }]}>{line.text || ' '}</Text>
            )
          })}
        </View>
      </ScrollView>
      {lines.length > shown.length ? <Text style={[type.caption, { color: theme.text3 }]}>{t('moreLines', { count: lines.length - shown.length })}</Text> : null}
    </View>
  )
}

function CodeBox({ text, limit = 4000 }: { text: string; limit?: number }) {
  const theme = useTheme()
  return (
    <View style={[styles.output, { backgroundColor: theme.codeBg }]}>
      <Text selectable style={[styles.outputText, { color: theme.textMuted }]}>{cut(text, limit)}</Text>
    </View>
  )
}

// What a subagent was told and what it brought back.
function SubagentBody({ tool }: { tool: Tool }) {
  const theme = useTheme()
  const { prompt } = subagentBrief(tool.input)
  return (
    <View style={styles.toolBody}>
      {prompt ? (
        <View style={styles.section}>
          <Text style={[type.caption, styles.stepName, { color: theme.textMuted }]}>{t('subagentInstructions')}</Text>
          <Text selectable style={[type.secondary, { color: theme.text }]} numberOfLines={12}>{prompt}</Text>
        </View>
      ) : null}
      <View style={styles.section}>
        <Text style={[type.caption, styles.stepName, { color: theme.textMuted }]}>{t('subagentResult')}</Text>
        {tool.output ? <Markdown text={cut(tool.output, 8000)} /> : <Text style={[type.secondary, { color: theme.textMuted }]}>{tool.status === 'running' ? t('subagentRunning') : t('subagentNoResult')}</Text>}
      </View>
    </View>
  )
}

// What a call came to at the end of its line: still running, how it ended where that is news, and
// what it changed or cost.
function ToolTrail({ tool }: { tool: Tool }) {
  const theme = useTheme()
  const status = toolDisplayStatus(tool)
  const exit = commandExitCode(tool)
  const counts = tool.diffs.length > 0 ? diffCounts(tool.diffs) : null
  const metrics = tool.metrics
  return (
    <View style={styles.trail}>
      {tool.background ? <Text style={[type.micro, styles.badge, { color: theme.running, backgroundColor: theme.runningSoft }]}>{t('background')}</Text> : null}
      {counts ? <Text style={[type.micro, { color: theme.success }]}>+{counts.added} <Text style={{ color: theme.danger }}>−{counts.removed}</Text></Text> : null}
      {metrics ? <Text style={[type.micro, { color: theme.text3 }]}>{metrics.tools > 0 ? t('subagentMetrics', { tools: metrics.tools, tokens: formatTokens(metrics.tokens) }) : t('subagentTook', { time: workedFor(metrics.durationMs) })}</Text> : null}
      {exit !== null && exit !== 0 ? <Text style={[type.micro, { color: theme.danger }]}>exit {exit}</Text> : null}
      {status === 'running' ? <ActivityIndicator size="small" color={theme.text3} />
        : status === 'failed' ? <CircleX size={15} color={theme.danger} />
        : status === 'denied' ? <Text style={[type.micro, { color: theme.textMuted }]}>{t('toolDenied')}</Text>
        : status === 'interrupted' ? <Text style={[type.micro, { color: theme.textMuted }]}>{t('toolInterrupted')}</Text> : null}
    </View>
  )
}

function ToolLine({ tool }: { tool: Tool }) {
  const theme = useTheme()
  const relative = useRelative()
  const agents = useSession((s) => s.agents)
  const [open, setOpen] = useState(false)
  const Icon = toolIcon(tool)
  const subagent = isSubagent(tool.name)
  const kind = subagent ? subagentBrief(tool.input).kind : null
  const exit = commandExitCode(tool)
  const details = subagent || Boolean(tool.input || tool.output || tool.diffs.length > 0 || (exit !== null && exit !== 0))
  const stopped = tool.stopReason === 'timeLimit' ? t('stoppedAtLimit') : tool.stopReason === 'user' ? t('stoppedByYou') : null
  const detail = relative(toolDetail(tool, agents))
  return (
    <View>
      <Pressable accessibilityRole={details ? 'button' : undefined} accessibilityState={details ? { expanded: open } : undefined} disabled={!details} onPress={() => setOpen(!open)} style={styles.stepRow}>
        <View style={styles.glyph}><Icon size={16} color={toolDisplayStatus(tool) === 'failed' ? theme.danger : theme.text3} strokeWidth={1.9} /></View>
        <Text style={[type.secondary, styles.stepText, { color: theme.textMuted }]} numberOfLines={1}>
          {kind ? `${toolLabel(tool.name, tool.display)} · ${kind}` : toolLabel(tool.name, tool.display)}
          {detail ? <Text style={{ color: theme.text3 }}> {detail}</Text> : null}
        </Text>
        <ToolTrail tool={tool} />
      </Pressable>
      {stopped ? <Text style={[type.caption, styles.stopped, { color: theme.waiting }]}>{stopped}</Text> : null}
      {open ? (subagent ? <SubagentBody tool={tool} /> : (
        <View style={styles.toolBody}>
          {tool.diffs.map((diff, index) => <DiffView key={`${diff.path}:${index}`} diff={diff} />)}
          {tool.input && tool.diffs.length === 0 ? <CodeBox text={tool.input} limit={2000} /> : null}
          {tool.output ? <CodeBox text={tool.output} /> : null}
        </View>
      )) : null}
      {tool.images?.length ? <View style={styles.toolImages}>{tool.images.map((image) => <ChatImageView key={image.id} image={image} />)}</View> : null}
    </View>
  )
}

// A run of tool calls: one line when it is one call, else folded behind what the run did ("读取 3 个
// 文件，运行 2 个命令"), or what the running call says it does.
export const ToolGroup = memo(function ToolGroup({ tools }: { tools: readonly Tool[] }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  if (tools.length === 1) return <ToolLine tool={tools[0]!} />
  const run = toolRunStatus(tools)
  const headline = tools.find((tool) => tool.status === 'running')?.description ?? runSummary(tools)
  const counters = [run.failed ? t('runFailed', { count: run.failed }) : null, run.denied ? t('runDenied', { count: run.denied }) : null, run.interrupted ? t('runInterrupted', { count: run.interrupted }) : null].filter(Boolean).join(' · ')
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={styles.stepRow}>
        <View style={styles.glyph}>{open ? <ChevronDown size={16} color={theme.text3} /> : <ChevronRight size={16} color={theme.text3} />}</View>
        <Text style={[type.secondary, styles.stepText, { color: theme.textMuted }]} numberOfLines={1}>{headline}</Text>
        {counters ? <Text style={[type.micro, { color: run.failed ? theme.danger : theme.textMuted }]}>{counters}</Text> : null}
        {run.status === 'running' ? <ActivityIndicator size="small" color={theme.text3} /> : null}
      </Pressable>
      {open ? tools.map((tool) => <ToolLine key={`${tool.stageId}/${tool.id}`} tool={tool} />) : null}
    </View>
  )
})

export const ReasoningLine = memo(function ReasoningLine({ item }: { item: Extract<ChatItem, { kind: 'reasoning' }> }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
      <View style={styles.stepRow}>
        <View style={styles.glyph}><Brain size={16} color={theme.text3} strokeWidth={1.9} /></View>
        <Text style={[type.secondary, { color: theme.text3 }]}>{t('thinking')}</Text>
        {open ? <ChevronDown size={14} color={theme.text3} /> : <ChevronRight size={14} color={theme.text3} />}
      </View>
      {open ? <Text selectable style={[type.secondary, styles.indented, { color: theme.textMuted }]}>{item.text}</Text> : null}
    </Pressable>
  )
})

function resolutionText(resolution: Approval['resolution'] | Question['resolution']): string {
  return resolution === 'allowed' ? t('allowed') : resolution === 'allowedForSession' ? t('allowForSession') : resolution === 'denied' ? t('denied') : resolution === 'answered' ? t('answered') : t('cancelled')
}

// Where a request sits in the stream: one line; the card to answer it is docked above the composer.
export function RequestLine({ item }: { item: Approval | Question }) {
  const theme = useTheme()
  const relative = useRelative()
  const open = item.resolution === null
  const title = relative(item.kind === 'approval' ? item.title : item.questions[0]?.question ?? '')
  const Icon = open ? Hand : item.resolution === 'denied' || item.resolution === 'cancelled' ? CircleX : CircleCheck
  const color = open ? theme.waiting : item.resolution === 'denied' || item.resolution === 'cancelled' ? theme.textMuted : theme.success
  return (
    <View style={styles.stepRow}>
      <View style={styles.glyph}><Icon size={16} color={color} strokeWidth={1.9} /></View>
      <Text style={[type.secondary, styles.stepText, { color: open ? theme.text : theme.textMuted }]} numberOfLines={2}>{title}</Text>
      <Text style={[type.micro, { color }]}>{open ? t('waitingShort') : resolutionText(item.resolution)}</Text>
    </View>
  )
}

function decisionText(decision: ChatDecision): string {
  return decision === 'allow' ? t('allowOnce') : decision === 'allowForSession' ? t('allowForSession') : t('deny')
}

// What a request says, scrolling once it is taller than its share of the screen, so the answer below
// it stays in reach however long the questions or the plan run.
type DockScroll = ComponentRef<typeof ScrollView>

function DockBody({ children, ref, measure }: { children: ReactNode; ref?: Ref<DockScroll>; measure: DockMeasure }) {
  const { height } = useWindowDimensions()
  return (
    // With the keyboard up the card can fill all the room above the composer, leaving no chat to drag:
    // on iOS, which has no back key, dragging the card puts the keyboard away instead.
    <ScrollView ref={ref} {...measure} style={[styles.dockBody, { maxHeight: height * 0.4 }]} contentContainerStyle={styles.dockBodyContent} nestedScrollEnabled keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'on-drag' : 'none'}>
      {children}
    </ScrollView>
  )
}

// The card floating over the composer while a request waits: its kicker, what it asks, its answers.
export function DockCard({ children }: { children: ReactNode }) {
  const theme = useTheme()
  return <View style={[styles.dock, { backgroundColor: theme.surface, borderColor: theme.border, shadowColor: theme.shadow }]}>{children}</View>
}

type DockMeasure = Pick<ScrollViewProps, 'onLayout' | 'onContentSizeChange'>

// Folds the card when the room its body is given cannot show the request (see dock-fold); measure
// goes on its DockBody. typing: in a field of the card's own, which must stay in view instead.
// whole: an approval, which is shown in full or not at all (dock-fold's DockRoom.whole).
function useDockFolded(typing = false, whole = false): { folded: boolean; measure: DockMeasure } {
  const { height, fontScale } = useWindowDimensions()
  const keyboard = useKeyboardHeight()
  const [body, setBody] = useState<number | null>(null)
  const [content, setContent] = useState<number | null>(null)
  const [latched, setLatched] = useState(false)
  const folded = dockFolded({ keyboard, window: height, fontScale, typing, whole, body, content, folded: latched })
  // Remembered from render to render; set while rendering, React re-renders at once.
  if (folded !== latched) setLatched(folded)
  return {
    folded,
    measure: { onLayout: (event) => setBody(event.nativeEvent.layout.height), onContentSizeChange: (_width, next) => setContent(next) }
  }
}

// A folded card: what kind of request and what it asks, on one line; tapped, the keyboard goes and
// the card opens in full again.
function FoldedDock({ icon, label, summary }: { icon: ReactNode; label: string; summary: string }) {
  const theme = useTheme()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label} · ${summary}`} accessibilityState={{ expanded: false }} onPress={() => { tap(); void KeyboardController.dismiss() }}
      style={[styles.dock, styles.dockFolded, { backgroundColor: theme.surface, borderColor: theme.border, shadowColor: theme.shadow }]}>
      {icon}
      <Text style={[type.sectionLabel, { color: theme.waiting }]}>{label}</Text>
      <Text style={[type.secondary, styles.flex, { color: theme.text }]} numberOfLines={1}>{summary}</Text>
      <ChevronUp size={16} color={theme.text3} />
    </Pressable>
  )
}

// "需要你确认 · 1/3": what kind of request, and where it stands among those open.
function DockKicker({ icon, label, open }: { icon: ReactNode; label: string; open?: number }) {
  const theme = useTheme()
  return (
    <View style={styles.kicker}>
      {icon}
      <Text style={[type.sectionLabel, { color: theme.waiting }]}>{open && open > 1 ? `${label} · 1/${open}` : label}</Text>
    </View>
  )
}

// The open approval, docked above the composer: what is asked, deny and the plain allow side by side,
// the lasting allows as links under them.
// The call an approval asks about, where this chat has it.
export function approvalTool(items: readonly ChatItem[], item: Approval): Tool | undefined {
  return item.toolItemId ? items.find((each): each is Tool => each.kind === 'tool' && each.id === item.toolItemId && each.stageId === item.stageId) : undefined
}

// tool: the call it asks about, whose input holds the whole command where the title has only its
// first line.
export function ApprovalDock({ item, tool, conversation }: { item: Approval; tool: Tool | undefined; conversation: Conversation }) {
  const theme = useTheme()
  const relative = useRelative()
  const command = isCommandRequest(item.tool)
  // A command reads as code under what the agent says it does; a file approval's detail is
  // often the file's name again.
  const title = command && item.detail ? item.detail : relative(item.title)
  const code = command ? relative(tool?.input ?? item.title) : item.detail && !title.endsWith(item.detail.trim()) ? relative(item.detail) : null
  const [busy, setBusy] = useState<string | null>(null)
  const plan = isPlanApproval(item)
  const modes = (item.runModes ?? []).filter((mode): mode is ChatPermissionMode => typeof mode === 'string')
  const [mode, setMode] = useState<ChatPermissionMode | null>(modes[0] ?? null)
  const options = item.choices?.length
    ? item.choices.map((choice) => ({ key: choice.id, label: choice.label ?? decisionText(choice.decision), decision: choice.decision, choice: choice.id }))
    : item.decisions.map((decision) => ({ key: decision, label: decisionText(decision), decision, choice: undefined }))
  const allows = options.filter((option) => option.decision !== 'deny')
  const denies = options.filter((option) => option.decision === 'deny')
  const primary = allows[0]
  const deny = denies[0]
  const links = [...allows.slice(1), ...denies.slice(1)]
  const answer = async (key: string, decision: ChatDecision, choice?: string) => {
    confirmTap()
    setBusy(key)
    await respond(conversation.id, item.requestId, decision, { ...(choice ? { choice } : {}), ...(plan && mode && decision !== 'deny' ? { mode } : {}) })
    setBusy(null)
  }
  const open = conversation.chat?.request?.requestId === item.requestId ? conversation.chat.request.open : undefined
  const { folded, measure } = useDockFolded(false, true)
  if (folded) return <FoldedDock icon={<Shield size={14} color={theme.waiting} strokeWidth={2.2} />} label={t('needsApproval')} summary={title} />
  return (
    <DockCard>
      <DockBody measure={measure}>
        <DockKicker icon={<Shield size={14} color={theme.waiting} strokeWidth={2.2} />} label={t('needsApproval')} open={open} />
        <Text style={[type.rowTitle, { color: theme.text }]} numberOfLines={3}>{title}</Text>
        {plan && item.detail ? (
          // A plan is the agent's Markdown, read in full before it runs.
          <View style={[styles.plan, { backgroundColor: theme.raised }]}>
            <Markdown text={item.detail} />
          </View>
        ) : code && command ? <CommandBlock command={code} lines={4} />
          : code ? <Text style={[styles.code, { color: theme.textMuted, backgroundColor: theme.raised }]} numberOfLines={8}>{code}</Text> : null}
        {canOperate() && plan && modes.length > 0 ? (
          <View style={styles.chips}>
            {modes.map((each) => (
              <Pressable key={each} accessibilityRole="button" accessibilityState={{ selected: each === mode }} onPress={() => setMode(each)} style={[styles.chip, { backgroundColor: each === mode ? theme.primary : theme.raised }]}>
                <Text style={[type.caption, { color: each === mode ? theme.primaryText : theme.text, fontWeight: '600' }]}>{modeName(conversation.agent, each)}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </DockBody>
      {/* Out of the scrolling part, so the warning is never half cut off above the answers. */}
      {item.reason ? <Text style={[type.caption, { color: theme.textMuted }]}>{item.reason}</Text> : null}
      {canOperate() ? (
        <>
          <View style={styles.dockButtons}>
            {deny ? <Button label={deny.label} busy={busy === deny.key} disabled={busy !== null && busy !== deny.key} onPress={() => void answer(deny.key, deny.decision, deny.choice)} style={styles.flex} /> : null}
            {primary ? <Button label={primary.label} kind="primary" busy={busy === primary.key} disabled={busy !== null && busy !== primary.key} onPress={() => void answer(primary.key, primary.decision, primary.choice)} style={styles.flex} /> : null}
          </View>
          {links.map((option) => (
            <Pressable key={option.key} accessibilityRole="button" disabled={busy !== null} hitSlop={6} onPress={() => void answer(option.key, option.decision, option.choice)} style={styles.dockLink}>
              {busy === option.key ? <ActivityIndicator size="small" color={theme.accent} /> : <Text style={[type.rowSub, styles.strong, { color: option.decision === 'deny' ? theme.danger : theme.accent }]}>{option.label}</Text>}
            </Pressable>
          ))}
        </>
      ) : viewsOnly() ? <Text style={[type.caption, { color: theme.textMuted }]}>{t('viewOnly')}</Text> : null}
    </DockCard>
  )
}

export function QuestionDock({ item, conversation }: { item: Question; conversation: Conversation }) {
  const theme = useTheme()
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [busy, setBusy] = useState(false)
  const [typing, setTyping] = useState(false)
  const { folded, measure } = useDockFolded(typing)
  const body = useRef<DockScroll>(null)
  const tops = useRef<Record<string, number>>({})
  const typed = (question: ChatQuestion) => question.freeTextField ? picked[question.freeTextField]?.[0] ?? '' : ''
  const answered = (question: ChatQuestion) => typed(question).trim() !== ''
    || (question.freeTextField !== question.id && (picked[question.id]?.length ?? 0) > 0)
  // A single answer picked moves on to the next question not yet answered, which may be off view.
  const pick = (question: ChatQuestion, value: string) => {
    setPicked((current) => {
      const now = current[question.id] ?? []
      const selected = question.multiSelect ? (now.includes(value) ? now.filter((each) => each !== value) : [...now, value]) : [value]
      const next = { ...current, [question.id]: selected }
      if (!question.multiSelect && question.freeTextField) delete next[question.freeTextField]
      return next
    })
    if (question.multiSelect) return
    const next = item.questions.find((each) => each.id !== question.id && !answered(each))
    const top = next ? tops.current[next.id] : undefined
    if (top !== undefined) body.current?.scrollTo({ y: top, animated: true })
  }
  const writeAnswer = (question: ChatQuestion, text: string) => {
    const field = question.freeTextField
    if (!field) return
    setPicked((current) => {
      const next = { ...current }
      if (text) next[field] = [text]
      else delete next[field]
      if (text.trim() && !question.multiSelect && field !== question.id) delete next[question.id]
      return next
    })
  }
  const complete = item.questions.every(answered)
  const submit = () => {
    const answers = { ...picked }
    for (const question of item.questions) {
      const field = question.freeTextField
      if (!field) continue
      const text = typed(question).trim()
      if (text) answers[field] = [text]
      else delete answers[field]
    }
    confirmTap()
    setBusy(true)
    void respond(conversation.id, item.requestId, 'allow', { answers }).finally(() => setBusy(false))
  }
  // Asked in passing, a question with nothing to pick is answered by a message from the composer,
  // so the dock only shows it in full.
  const unpickable = item.questions.some((question) => question.options.length === 0 && !question.freeTextField)
  const open = conversation.chat?.request?.requestId === item.requestId ? conversation.chat.request.open : undefined
  if (folded) return <FoldedDock icon={<StatusGlyph status="waiting" />} label={t('asksYou')} summary={item.questions[0]?.question ?? ''} />
  return (
    <DockCard>
      <DockKicker icon={<StatusGlyph status="waiting" />} label={t('asksYou')} open={open} />
      {item.async ? <Text style={[type.caption, { color: theme.textMuted }]}>{t(unpickable ? 'asyncQuestionReplyBelow' : 'asyncQuestion')}</Text> : null}
      <DockBody ref={body} measure={measure}>
      {item.questions.map((question) => (
        <View key={question.id} style={styles.question} onLayout={(event) => { tops.current[question.id] = event.nativeEvent.layout.y }}>
          <Text style={[type.rowTitle, { color: theme.text }]}>{question.question}</Text>
          {question.options.map((option) => {
            const value = option.id ?? option.label
            const chosen = picked[question.id]?.includes(value) ?? false
            return (
              <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: chosen }} disabled={!canOperate()} onPress={() => pick(question, value)}
                style={[styles.option, { backgroundColor: theme.raised, borderColor: chosen ? theme.selected : 'transparent' }]}>
                <View style={styles.flex}>
                  <Text style={[type.secondary, { color: theme.text, fontWeight: '600' }]}>{option.label}</Text>
                  {option.description ? <Text style={[type.caption, { color: theme.textMuted }]}>{option.description}</Text> : null}
                </View>
                {chosen ? <CircleCheck size={18} color={theme.selected} /> : null}
              </Pressable>
            )
          })}
          {question.freeTextField && (
            <TextInput
              value={typed(question)}
              onChangeText={(text) => writeAnswer(question, text)}
              onFocus={() => setTyping(true)}
              onBlur={() => setTyping(false)}
              editable={canOperate() && !busy}
              maxLength={2000}
              placeholder={t('writeOwnAnswer')}
              accessibilityLabel={`${question.question} · ${t('writeOwnAnswer')}`}
              placeholderTextColor={theme.textMuted}
              style={[type.secondary, styles.option, { color: theme.text, backgroundColor: theme.raised, borderColor: 'transparent' }]}
            />
          )}
        </View>
      ))}
      </DockBody>
      {canOperate() && !(item.async && unpickable) ? (
        <Button label={t('submitAnswer')} kind="primary" busy={busy} disabled={!complete} wide onPress={submit} />
      ) : viewsOnly() ? <Text style={[type.caption, { color: theme.textMuted }]}>{t('viewOnly')}</Text> : null}
    </DockCard>
  )
}

export function NoticeLine({ text, tone, more = false }: { text: string; tone: 'info' | 'warning' | 'error'; more?: boolean }) {
  const theme = useTheme()
  const color = tone === 'error' ? theme.danger : tone === 'warning' ? theme.waiting : theme.textMuted
  const Icon = tone === 'info' ? Info : CircleAlert
  return (
    <View style={styles.notice}>
      <Icon size={14} color={color} />
      <Text selectable style={[type.caption, styles.flex, { color }]}>{text}</Text>
      {more ? <ChevronRight size={14} color={color} /> : null}
    </View>
  )
}

// A notice of the stage's: the compaction as a divider, a long one folded to its first line, and a
// way to try a turn again where core offers one.
export function ChatNotice({ item, conversationId }: { item: Extract<ChatItem, { kind: 'notice' }>; conversationId: string }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const [retrying, setRetrying] = useState(false)
  if (item.text === CONTEXT_COMPACTED) {
    return (
      <View style={styles.divider}>
        <View style={[styles.rule, { backgroundColor: theme.border }]} />
        <Text style={[type.micro, { color: theme.text3 }]}>{t('contextCompacted')}</Text>
        <View style={[styles.rule, { backgroundColor: theme.border }]} />
      </View>
    )
  }
  const text = readableNotice(item.text)
  const [first = '', ...rest] = text.split('\n')
  const more = first.length > 160 || rest.some((line) => line.trim() !== '')
  const retry = item.action?.kind === 'retryTurn' && canOperate() ? item.action : null
  return (
    <View style={styles.section}>
      <Pressable disabled={!more} onPress={() => setOpen(!open)}>
        <NoticeLine text={open ? text : more && first.length > 160 ? `${first.slice(0, 160)}…` : first} tone={item.level} more={more && !open} />
      </Pressable>
      {retry ? (
        <Pressable disabled={retrying} onPress={() => {
          confirmTap()
          setRetrying(true)
          void retryTurn(conversationId, item.stageId, item.id, retry.sync).finally(() => setRetrying(false))
        }} style={[styles.retry, { backgroundColor: theme.raised }]}>
          <RotateCcw size={14} color={theme.text} />
          <Text style={[type.caption, styles.stepName, { color: theme.text }]}>{retry.sync ? t('syncDelivery') : retry.stop ? (retrying ? t('stopping') : t('stopAndRetry')) : retrying ? t('reconnecting') : t('reconnectAndRetry')}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

export function UsageLimitLine({ item }: { item: Extract<ChatItem, { kind: 'usageLimit' }> }) {
  return <NoticeLine text={usageLimitText(item)} tone={item.status === 'continued' ? 'info' : 'warning'} />
}

// How a turn ended: one quiet line when it completed, with its per-request TTFB and TPS folded
// behind it; a notice when it did not.
export function TurnEnd({ item, agent }: { item: Extract<ChatItem, { kind: 'turn' }>; agent: AgentKind }) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const capability = agentDescriptor(agent).capabilities.turnMetrics
  const showMetrics = shouldShowTurnPerformance(item, capability)
  const requests = showMetrics ? turnRequestLines(item, capability) : []
  const expandable = requests.length > 0
  const completed = item.state === 'completed'
  const muted = [type.caption, { color: theme.text3 }]
  return (
    <View style={styles.turnWrap}>
      {completed ? null : <NoticeLine text={turnText(item)} tone={item.state === 'interrupted' ? 'warning' : 'error'} />}
      {completed || showMetrics ? (
        <Pressable
          accessible
          accessibilityLabel={[completed ? turnText(item) : null, showMetrics ? turnPerformanceText(item, capability) : null].filter(Boolean).join(' · ')}
          accessibilityRole={expandable ? 'button' : undefined}
          accessibilityState={expandable ? { expanded: open } : undefined}
          disabled={!expandable}
          onPress={() => setOpen((value) => !value)}
          style={styles.turnLine}
        >
          {completed ? <Text style={[muted, styles.flexShrink]} numberOfLines={1}>{turnText(item)}</Text> : null}
          {/* Icons in place of the names, which the expanded list spells out. */}
          {showMetrics ? turnMetricValues(item, capability).map(({ metric, value }, index) => (
            <Fragment key={metric}>
              {index > 0 || completed ? <Text style={muted}>·</Text> : null}
              {metric === 'ttfb' ? <Clock size={12} color={theme.text3} /> : <Gauge size={12} color={theme.text3} />}
              <Text style={muted}>{value}</Text>
            </Fragment>
          )) : null}
          {expandable ? (open ? <ChevronDown size={14} color={theme.text3} /> : <ChevronRight size={14} color={theme.text3} />) : null}
        </Pressable>
      ) : null}
      {showMetrics && expandable && open ? (
        <View style={[styles.turnRequestsList, { borderLeftColor: theme.border }]}>
          {requests.map((line, index) => (
            <Text key={index} style={[type.micro, { color: theme.textMuted }]}>{line}</Text>
          ))}
        </View>
      ) : null}
    </View>
  )
}

// The agent's steps for a turn, as it last reported them: progress, not to-dos.
export const StepsCard = memo(function StepsCard({ item }: { item: Extract<ChatItem, { kind: 'todos' }> }) {
  const theme = useTheme()
  const done = item.todos.filter((todo) => todo.status === 'completed').length
  return (
    <View style={[styles.card, { borderColor: theme.border }]}>
      <View style={styles.cardHead}>
        <ListChecks size={15} color={theme.textMuted} />
        <Text style={[type.secondary, { color: theme.text, fontWeight: '600' }]}>{t('checklistTitle')}</Text>
        <Text style={[type.caption, { color: theme.text3 }]}>{done}/{item.todos.length}</Text>
      </View>
      <ChecklistSteps todos={item.todos} />
    </View>
  )
})

// The agent's steps, each with how far it is: done, under way or still to come.
export function ChecklistSteps({ todos }: { todos: readonly ChatTodo[] }) {
  const theme = useTheme()
  return todos.map((todo, index) => (
    <View key={index} style={styles.todo}>
      {/* The spinner is wider than the marks; centred in their width, every step's text lines up. */}
      <View style={styles.todoGlyph}>
        {todo.status === 'completed' ? <CircleCheck size={15} color={theme.success} /> : todo.status === 'in_progress' ? <ActivityIndicator size="small" color={theme.running} /> : <View style={[styles.todoDot, { borderColor: theme.text3 }]} />}
      </View>
      <Text style={[type.secondary, styles.flex, { color: todo.status === 'completed' ? theme.text3 : theme.text }, todo.status === 'completed' && styles.strike]}>{todo.content}</Text>
    </View>
  ))
}

export const AssistantText = memo(function AssistantText({ text }: { text: string }) {
  return <Markdown text={text} />
})

// While the agent works and asks nothing: a pill of three breathing dots, what it is doing and for
// how long the turn has run (when the core says when it began); still under reduced motion.
export function StagePill({ doing, startedAt }: { doing: string | null; startedAt: number | null }) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const phase = useRef(new Animated.Value(0)).current
  const now = useNow(1_000, startedAt !== null)
  useEffect(() => {
    if (reduced) return
    const loop = Animated.loop(Animated.timing(phase, { toValue: 1, duration: 1200, useNativeDriver: true }))
    loop.start()
    return () => loop.stop()
  }, [phase, reduced])
  return (
    <View style={[styles.stage, { backgroundColor: theme.raised }]} accessibilityLiveRegion="polite">
      <View style={styles.dots}>
        {[0, 1, 2].map((index) => (
          <Animated.View key={index} style={[styles.dot, { backgroundColor: theme.running, opacity: reduced ? 0.7 : phase.interpolate({ inputRange: [0, (index + 1) / 4, 1], outputRange: [0.25, 1, 0.25] }) }]} />
        ))}
      </View>
      <Text style={[type.caption, styles.flexShrink, { color: theme.textMuted }]} numberOfLines={1}>
        {doing ?? t('working')}{startedAt !== null ? ` · ${elapsed(now - startedAt)}` : ''}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  flexShrink: { flexShrink: 1 },
  strong: { fontWeight: '600' },
  image: { borderRadius: radius.control, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', gap: space.xs },
  userRow: { alignItems: 'flex-end', gap: space.xs },
  userImages: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, justifyContent: 'flex-end' },
  userFiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, justifyContent: 'flex-end' },
  fileCard: { maxWidth: 250, flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.control, paddingHorizontal: space.sm, paddingVertical: space.sm },
  fileIcon: { width: 30, height: 30, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  bubble: { maxWidth: '86%', paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.group },
  bubbleBlocks: { gap: space.sm },
  bubbleQuote: { borderLeftWidth: 3, paddingLeft: space.sm },
  // One text column for every step: a 20pt glyph slot, then the sentence.
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 32 },
  glyph: { width: 20, alignItems: 'center' },
  stepText: { flex: 1 },
  stepName: { fontWeight: '600', flexShrink: 0 },
  indented: { marginLeft: 28 },
  quote: { maxWidth: '86%', borderLeftWidth: 3, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: space.sm, gap: space.xs },
  toolBody: { gap: space.sm, paddingBottom: space.sm, marginLeft: 28 },
  toolImages: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, paddingBottom: space.sm, marginLeft: 28 },
  section: { gap: space.xs },
  diff: { borderRadius: radius.tile, padding: space.sm, gap: space.xs },
  trail: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  badge: { borderRadius: radius.pill, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden' },
  stopped: { paddingBottom: space.sm, marginLeft: 28 },
  divider: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  retry: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 7, marginLeft: space.lg },
  turnWrap: { gap: 2 },
  turnLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, minHeight: 24 },
  turnRequestsList: { marginLeft: space.sm, paddingLeft: space.sm, borderLeftWidth: StyleSheet.hairlineWidth, gap: 2 },
  output: { borderRadius: radius.tile, padding: space.sm, marginBottom: space.sm },
  outputText: { fontFamily: mono, fontSize: 12, lineHeight: 18 },
  // It and its body give way when the room above the composer runs out (the keyboard is up), the
  // answers kept and the body scrolling.
  dock: {
    flexShrink: 1, marginHorizontal: space.md, marginBottom: space.sm, borderRadius: radius.floating, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 10,
    elevation: 6, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 1, shadowRadius: 20
  },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 18, borderRadius: radius.tile, paddingHorizontal: space.md, paddingVertical: 9, overflow: 'hidden' },
  plan: { borderRadius: radius.control, padding: space.md },
  dockBody: { flexGrow: 0, flexShrink: 1 },
  dockFolded: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: space.md },
  dockBodyContent: { gap: 10 },
  dockButtons: { flexDirection: 'row', gap: space.sm },
  dockLink: { alignSelf: 'center', minHeight: 32, justifyContent: 'center', paddingHorizontal: space.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 7 },
  question: { gap: space.sm },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.control, borderWidth: 1.5, padding: space.md },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.xs },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.group, padding: 14, gap: space.sm },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  todo: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  todoGlyph: { width: 15, alignItems: 'center', justifyContent: 'center' },
  todoDot: { width: 13, height: 13, borderRadius: radius.pill, borderWidth: 1.5, marginHorizontal: 1 },
  strike: { textDecorationLine: 'line-through' },
  stage: { alignSelf: 'flex-start', maxWidth: '100%', height: 28, flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingLeft: 10, paddingRight: space.md, borderRadius: radius.pill },
  dots: { flexDirection: 'row', gap: 3 },
  dot: { width: 5, height: 5, borderRadius: radius.pill }
})
