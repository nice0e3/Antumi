import { PetPermissionBubble } from '../src/renderer/src/components/PetPermissionBubble'
import { createRoot } from 'react-dom/client'
import { composeMessage, createRpcClient, Squad, Task, type ChatItem, type ChatReference, type ChatQueued, type Conversation } from '@antumi/protocol'
import { ConversationChat } from '../src/renderer/src/components/ConversationChat'
import { TaskChat } from '../src/renderer/src/components/TaskChat'
import { saveComposerDraft } from '../src/renderer/src/composer-drafts'
import { receiveChatItems, useChat } from '../src/renderer/src/chat-state'
import { useCore } from '../src/renderer/src/core-store'
import { usePanelShortcuts } from '../src/renderer/src/panel-shortcuts'
import { backendAccess } from '../src/renderer/src/desktop-bridge'
import { codexCommands } from '../../core/src/agents/codex/codex-commands'
import '../src/renderer/src/styles.css'

const query = new URLSearchParams(location.search)
const id = 'a0000000-0000-4000-8000-000000000021'
const stageId = 'a0000000-0000-4000-8000-000000000022'
const queueRef = 'a0000000-0000-4000-8000-000000000024'
const taskId = 'a0000000-0000-4000-8000-000000000025'
const teamPlan = query.has('team-plan')
const taskChat = query.has('task')
const upload = query.get('upload')
const leading = query.get('leading')
const resume = query.get('resume')
const interrupt = query.get('interrupt')
const compact = { name: 'compact', description: 'Compact with instructions', argumentHint: '[instructions]' }
const conversation: Conversation = {
  id, ...(teamPlan ? { planOnly: true } : {}), agent: resume ? 'codearts' : leading === 'agent-command' ? 'zcode' : 'codex', ...(taskChat ? { taskId } : {}), title: 'Example', titleLocked: true,
  sessionId: resume ? null : 'session', workspacePath: '/project', projectPaths: ['/project'], managedWorkspace: false,
  createdAt: 0, updatedAt: 0, chat: resume ? null : { turn: upload || leading ? 'idle' : 'running', ...(interrupt ? { interruptTurnKey: 'turn-a' } : {}) }
}
const task = Task.parse({
  id: taskId, title: 'Example task', details: '', status: teamPlan ? 'pending' : 'running', ...(teamPlan ? { squadId: taskId } : {}),
  repos: [{ path: '/project', worktreePath: null, branch: null }], dependsOn: [], agent: resume ? 'codearts' : 'codex',
  conversationId: id, createdAt: 0, updatedAt: 0
})
const image = (key: string) => ({ id: key.repeat(64) + '.png', width: 20, height: 10 })
function reference(text: string, name: string): ChatReference {
  const start = text.indexOf(name)
  return { start, end: start + name.length, target: { kind: 'file', path: '/project/' + name, relative: name } }
}
const originalText = 'original draft original.ts'
const originalQuote = { id: 'original-quote', text: 'original quote', note: 'original note', source: null }
const queuedText = composeMessage([{ text: 'queued quote', note: 'queued note', source: null }], 'queued file.ts')
const queue: ChatQueued = {
  ref: queueRef, text: queuedText, images: [image('b')], references: [reference(queuedText, 'file.ts')], held: false
}
const richHistory = query.has('rich')
const historyBody = leading === 'rewind' ? '/review main'
  : leading === 'task-copy' ? '/inspect check history.ts'
    : leading === 'copy' ? '/remote/drops/remote.txt check history.ts' : 'historical prompt history.ts'
const historyText = richHistory
  ? composeMessage([{ text: 'history quote', note: 'history note', source: null }], historyBody)
  : 'historical prompt'
const leadingPath = historyBody.startsWith('/') ? historyBody.split(' ')[0] : null
const historyReferences: ChatReference[] = leadingPath
  ? [{ start: historyText.indexOf(leadingPath), end: historyText.indexOf(leadingPath) + leadingPath.length, target: { kind: 'file', path: leadingPath, relative: null } }]
  : []
if (richHistory && historyBody.includes('history.ts')) historyReferences.push(reference(historyText, 'history.ts'))
const historic: ChatItem = {
  kind: 'user', id: 'u:historical', stageId, revision: 1, at: 1, text: historyText,
  images: [image('c')], ...(richHistory ? { references: historyReferences } : {})
}
function items(resumed = false): ChatItem[] {
  if (teamPlan) return [{
    kind: 'approval', id: 'plan', stageId, requestId: 'plan', revision: 1, at: 1, tool: 'ExitPlanMode',
    title: 'Plan', toolItemId: null, detail: 'Implement', decisions: ['allow', 'deny'], resolution: null
  }]
  const withdrawn = localStorage.getItem('withdrawn')
  const replies: ChatItem[] = query.has('quote') ? [
    { kind: 'assistant', id: 'reply', stageId, revision: 1, at: 2, text: 'First passage. Second passage.', streaming: false }
  ] : []
  return [historic, ...replies, {
    kind: 'state', id: 'state', stageId, revision: withdrawn || resumed ? 2 : 1, at: 2,
    queue: withdrawn || upload || leading || resume || query.has('copy') ? [] : [queue], models: [], permissionModes: [],
    permissionMode: null, model: null, effort: null, context: null, todos: [], activity: null, turnUsage: null, queued: null, steerable: false,
    commands: resume ? ((resume === 'removed') !== resumed ? [compact] : [])
      : leading === 'agent-command' ? [compact]
      : leading ? codexCommands([{ name: 'simplify', description: 'Simplify code.', path: '/skills/simplify/SKILL.md' }]) : []
  }]
}

const trace: { method: string; params: unknown }[] = []
let finishResume: (() => void) | undefined
let finishWithdrawal: (() => void) | undefined
let finishUpload: (() => void) | undefined
let finishStop: (() => void) | undefined
if (upload === 'remote-file') {
  window.antumi = {
    platform: 'win32',
    onFullScreenChange: () => () => {},
    getCoreEndpoint: async () => null,
    pickFolder: async () => null,
    setTheme: async () => {},
    backendAccess: async () => ({ where: { kind: 'ssh', host: 'fixture' }, filesHere: false }),
    localPathForFile: (file) => 'C:/fixture/' + file.name,
    putDropped: (path) => new Promise((resolve) => {
      trace.push({ method: 'antumi:put-dropped', params: { path } })
      finishUpload = () => resolve({ path: '/remote/drops/remote.txt' })
    })
  }
  await backendAccess()
}
const client = createRpcClient((raw) => {
  const frame = JSON.parse(raw)
  trace.push({ method: frame.method, params: frame.params })
  const reply = (result: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
  switch (frame.method) {
    case 'attachments.begin':
      return reply({ uploadId: 'fixture-upload' })
    case 'attachments.append':
      return reply({ ok: true })
    case 'attachments.commitText':
      finishUpload = () => {
        if (upload !== 'paste-rejected') return reply({ path: '/remote/pastes/input.txt' })
        client.receive(JSON.stringify({
          jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: 'fixture rejected text upload' }
        }))
      }
      return
    case 'conversations.watchChat':
      return reply({ items: items(), before: null })
    case 'conversations.continue':
    case 'tasks.resumeChat':
      finishResume = () => {
        const opened = { ...conversation, sessionId: 'resumed', chat: { turn: 'idle' as const } }
        receiveChatItems(id, items(true))
        useCore.setState({ conversations: { [id]: opened } })
        reply(frame.method === 'tasks.resumeChat' ? task : opened)
      }
      return
    case 'conversations.stages':
      return reply([])
    case 'conversations.stopInterruptedTurn':
      if (trace.filter((call) => call.method === frame.method).length === 1) {
        return client.receive(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: 'fixture stop failed' } }))
      }
      finishStop = () => {
        const stopped = { ...conversation, sessionId: null, chat: null }
        useCore.setState({ conversations: { [id]: stopped } })
        reply(stopped)
      }
      return
    case 'projects.recent':
    case 'projects.searchFiles':
      return reply([])
    case 'conversations.cancelQueued': {
      const withdrawn = localStorage.getItem('withdrawn')
      localStorage.setItem('withdrawn', 'yes')
      useChat.setState({ [id]: { items: items(), before: null } })
      if (withdrawn) return reply({ ok: true })
      finishWithdrawal = () => reply({ ok: true })
      return
    }
    case 'conversations.rewindCheck':
      return reply({ inPlace: true, reason: null, files: false, preview: null })
    case 'conversations.rewind':
      if (query.get('resolution') === 'unknown') return client.failAll(new Error('fixture connection closed before rewind reply'))
      if (query.get('resolution') === 'rejected') return client.receive(JSON.stringify({
        jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: 'fixture rewind rejected', data: { reason: 'rewind-unsupported' } }
      }))
      return reply({ files: null })
    case 'conversations.send':
      return reply(resume ? { ok: true } : { queued: true })
    default:
      return reply({ ok: true })
  }
})
const rpc = {
  ...client,
  features: [...(query.has('legacy') ? [] : ['deferred-conversation-start']), 'chat-options', 'chat-images', 'chat-references', 'chat-queue-edit-receipt', 'conversation-fork', 'conversation-rewind', 'chat-send-attempt', ...(upload ? ['pasted-text', 'file-mentions'] : []), ...(interrupt && interrupt !== 'legacy' ? ['chat-interrupt-recovery'] : [])],
  close() {}, closed: new Promise<void>(() => {})
}
useCore.setState({ rpc, conversations: { [id]: conversation }, tasks: { [taskId]: task }, chatCommands: leading ? [{
  id: 'a0000000-0000-4000-8000-000000000026', name: 'inspect', description: 'Inspect locally',
  prompt: 'Inspect: $ARGUMENTS', projectPath: null, createdAt: 0
}] : [] })
useChat.setState({ [id]: { items: items(), before: null } })
if (leading === 'literal' || leading === 'command' || leading === 'agent-command') saveComposerDraft(id, {
  text: '', images: [], mentions: [], quotes: [originalQuote]
})
if (resume) {
  const file = '/compact'
  saveComposerDraft(id, {
    text: resume === 'reference' ? file + ' now' : '', images: [image('a')],
    mentions: resume === 'reference' ? [{ start: 0, end: file.length, target: { kind: 'file', path: file, relative: null } }] : [],
    quotes: [originalQuote]
  })
}
if (!teamPlan && !leading && !resume && !query.has('reopen')) saveComposerDraft(id, {
  text: originalText, images: [image('a')], mentions: [reference(originalText, 'original.ts')], quotes: [originalQuote]
})
if (teamPlan) {
  const squad = Squad.parse({
    id: taskId, name: 'Team', leaderId: id, createdAt: 0, updatedAt: 0, archivedAt: null,
    members: [
      { id, name: 'Lead', agent: 'codex', capability: 'readOnly' },
      { id: stageId, name: 'Dev', agent: 'codex', capability: 'develop' }
    ]
  })
  const other = { ...squad, id: 'a0000000-0000-4000-8000-000000000027', name: 'Team B' }
  Object.assign(window, {
    showTeam: (available: boolean) => useCore.setState({ squads: available ? { [taskId]: squad } : {} }),
    switchTeam: () => {
      useCore.setState({ squads: { [taskId]: squad, [other.id]: other }, tasks: { [taskId]: { ...task, squadId: other.id } } })
      return other.id
    }
  })
}
Object.assign(window, {
  trace, browserOpen: () => useCore.getState().browserPanelOpen, finishResume: () => finishResume?.(), finishWithdrawal: () => finishWithdrawal?.(), coreError: () => useCore.getState().error,
  completeTurn: () => useCore.setState({ conversations: { [id]: { ...conversation, chat: interrupt === 'next-turn' ? { turn: 'running', interruptTurnKey: 'turn-b' } : { turn: 'idle' } } } }),
  finishStop: () => finishStop?.(),
  finishUpload: () => {
    if (!finishUpload) throw new Error('No upload is pending')
    finishUpload()
    finishUpload = undefined
  }
})
function CurrentChat() {
  usePanelShortcuts()
  const current = useCore((state) => state.conversations[id])
  return <ConversationChat conversation={current} />
}
const root = createRoot(document.getElementById('root')!)
if (query.has('pet')) {
  const dependency = { ...task, id: stageId, conversationId: null, squadId: null }
  useCore.setState({ tasks: { [taskId]: { ...task, dependsOn: [dependency.id] }, [dependency.id]: dependency } })
  root.render(<PetPermissionBubble
    queue={[{ conversationId: id, title: task.title, target: { kind: 'task', id: taskId },
      request: { requestId: 'plan', kind: 'approval', tool: 'ExitPlanMode', title: 'Plan', decisions: ['allow', 'deny'], open: 1 } }]}
    pickedId={id} onPick={() => {}} onOpenTarget={() => {}} onDismiss={() => {}}
  />)
} else root.render(taskChat ? <TaskChat taskId={taskId} /> : <CurrentChat />)
