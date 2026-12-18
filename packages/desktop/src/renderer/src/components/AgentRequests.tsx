import { t } from '../i18n'
import { useEffect, useMemo, useState } from 'react'
import { teamCallsStopped, teamCallsWaitingOnUser, type AgentKind, type AgentProfile, type ChatItem, type Conversation, type Discussion, type DiscussionMember } from '@antumi/protocol'
import type { AskedCall } from '../agent-requests'
import { openAgentCall, useAgentCalls, useAgentCallsSupported } from '../agent-calls'
import { tasksWaitingOnYou, useTaskCalls } from '../task-calls'
import { useTeamCalls } from '../team-calls'
import { pathShortener } from '../chat-state'
import { useWatchedChat } from '../chat-watch'
import { loadConversation, selectConversation, selectTask, useCore } from '../core-store'
import { conversationSurface, ChatSurfaceContext } from './chat-surface'
import { PendingRequests } from './ChatDock'
import { ChatRoots } from './ChatMarkdown'
import type { RequestItem } from './ChatRequestCards'
import { ChatPaths } from './ChatToolCard'
import { ProfileAvatar } from './AgentAvatar'
import { AgentIcon } from './icons'
import { AgentCallQuestions } from './AgentCallQuestions'
import { waiterShows } from '../agent-requests'

type StateItem = Extract<ChatItem, { kind: 'state' }>

// An agent working for the page in a conversation of its own (a group chat member, a delegated
// agent) that waits on the user. open: its own conversation, where all of its turn is.
// asked: the delegation it asks its caller through, whose open question it waits on instead of an
// approval of its own. note: what it waits for when there is nothing to answer here (a team paused,
// or stopped), said instead, with open as the way to it; it has no conversation then.
export type Waiter = { id: string; name: string; agent: AgentKind; profile?: AgentProfile | null; profileId?: string | null; open: () => void; openLabel?: string } & ({ conversationId: string; asked?: AskedCall; note?: undefined } | { conversationId?: undefined; note: string })

function WaiterAvatar({ waiter }: { waiter: Pick<Waiter, 'profile' | 'profileId' | 'agent'> }) {
  if (waiter.profile) return <ProfileAvatar profile={waiter.profile} />
  if (waiter.profileId) return <ProfileAvatar profile={{ id: waiter.profileId, agent: waiter.agent }} />
  return <AgentIcon agent={waiter.agent} />
}

// A member's own conversation, where all of its turn is: it is kept out of the list, so it may need
// fetching before it can be shown.
export async function openMember(member: DiscussionMember): Promise<void> {
  if (!useCore.getState().conversations[member.conversationId]) await loadConversation(member.conversationId)
  selectConversation(member.conversationId)
}

// What an agent asks of the user, answered here with the chat's own cards: its chat is held only
// while it waits. What the cards open beyond themselves (a plan, the changes, the browser) is in the
// agent's own conversation.
function WaiterRequest({ waiter, conversation }: { waiter: Waiter & { conversationId: string }; conversation: Conversation }) {
  const items = useWatchedChat(waiter.conversationId)
  const pending = useMemo(() => items.filter((item): item is RequestItem => (item.kind === 'approval' || item.kind === 'question') && item.resolution === null), [items])
  const tools = useMemo(() => new Map(items.flatMap((item) => (item.kind === 'tool' ? [[item.id, item] as const] : []))), [items])
  const modes = useMemo(() => items.findLast((item): item is StateItem => item.kind === 'state')?.permissionModes ?? [], [items])
  const roots = useMemo(() => (conversation.projectPaths.length ? conversation.projectPaths : [conversation.workspacePath]), [conversation])
  const shorten = useMemo(() => pathShortener(roots), [roots])
  const surface = useMemo(() => {
    const open = () => waiter.open()
    return { ...conversationSurface(conversation), showPlan: open, showChanges: open, showFileChange: open, showBrowser: open, handoff: null, fork: null }
  }, [conversation, waiter])
  const shows = waiterShows(pending.length, waiter.asked)
  if (shows === 'question' && waiter.asked) return <AgentCallQuestions call={waiter.asked} name={waiter.name} />
  if (shows === 'loading') return <p className="agent-request-loading muted">{t('DashboardPanel.loading')}</p>
  return (
    <ChatSurfaceContext.Provider value={surface}>
      <ChatPaths.Provider value={shorten}>
        <ChatRoots.Provider value={roots}>
          <PendingRequests conversation={conversation} pending={pending} tools={tools} modes={modes} />
        </ChatRoots.Provider>
      </ChatPaths.Provider>
    </ChatSurfaceContext.Provider>
  )
}

// The agents waiting on the user, above the page's composer: one at a time, a tab for each when
// several wait, so nothing needs their own conversations opened to be answered.
export function AgentRequests({ waiting, label }: { waiting: readonly Waiter[]; label: string }) {
  const conversations = useCore((s) => s.conversations)
  const [picked, setPicked] = useState<string | null>(null)
  const shown = waiting.find((waiter) => waiter.id === picked) ?? waiting[0]
  const conversation = shown?.conversationId ? conversations[shown.conversationId] : undefined
  // Their conversations are out of the list, so one may not be here yet.
  useEffect(() => {
    if (shown?.conversationId && !conversation) void loadConversation(shown.conversationId)
  }, [shown, conversation])
  if (!shown) return null
  return (
    <section className="agent-requests" aria-label={label}>
      <div className="agent-requests-head">
        {waiting.length > 1
          ? <div className="agent-requests-tabs" role="tablist" aria-label={label}>
            {waiting.map((waiter) => (
              <button key={waiter.id} type="button" role="tab" aria-selected={waiter === shown} className="agent-requests-tab" onClick={() => setPicked(waiter.id)}>
                <WaiterAvatar waiter={waiter} />{waiter.name}
              </button>
            ))}
          </div>
          : <span className="agent-requests-who"><WaiterAvatar waiter={shown} />{t('AgentRequests.waits', { name: shown.name })}</span>}
        <span className="chat-dock-spacer" />
        <button type="button" className="link-button" onClick={shown.open}>{shown.openLabel ?? t('AgentRequests.openConversation')}</button>
      </div>
      {shown.note !== undefined
        ? <p className="agent-request-note">{shown.note}</p>
        : conversation && <WaiterRequest key={shown.id} waiter={shown} conversation={conversation} />}
    </section>
  )
}

// A group chat's members waiting on the user.
export function DiscussionRequests({ discussion }: { discussion: Discussion }) {
  const waiting = useMemo(() => discussion.members.filter((member) => member.status === 'awaiting').map((member): Waiter => ({
    id: member.id, name: member.name, agent: member.agent, profileId: member.profileId, conversationId: member.conversationId, open: () => void openMember(member)
  })), [discussion.members])
  return <AgentRequests waiting={waiting} label={t('AgentRequests.membersLabel')} />
}

// A conversation's delegated agents and the tasks it handed out, waiting on the user, answered in
// the conversation that sent them.
export function DelegationRequests({ conversation }: { conversation: Conversation }) {
  const supported = useAgentCallsSupported(conversation)
  const { calls } = useAgentCalls(supported ? conversation.id : null)
  const { calls: tasks } = useTaskCalls(supported ? conversation.id : null)
  const { calls: teams } = useTeamCalls(supported ? conversation.id : null)
  const waiting = useMemo(() => [
    ...(calls ?? []).filter((call) => call.state === 'awaiting').map((call): Waiter => ({
      id: call.id, name: call.profile.name, agent: call.profile.agent, profile: call.profile, conversationId: call.conversationId, open: () => void openAgentCall(call), asked: call
    })),
    ...tasksWaitingOnYou(tasks ?? []).map((call): Waiter => ({
      id: call.id, name: t('HandedOutTasks.waiterName', { name: call.name, title: call.title }), agent: call.agent, profileId: call.profileId, conversationId: call.conversationId, open: () => selectTask(call.taskId)
    })),
    // A team's leader or member, on a core that says who of the team waits (team-call-waiting).
    ...teamCallsWaitingOnUser(teams ?? []).map(({ call, conversationId, member }): Waiter => ({
      id: `${call.id}:${conversationId}`, name: t('TeamCalls.waiterName', { name: member.name, team: call.squad.name }), agent: member.agent, profileId: member.profileId, conversationId, open: () => selectTask(call.taskId)
    })),
    // A team waiting with nothing to answer here: said, with the way to its task.
    ...teamCallsStopped(teams ?? []).map((call): Waiter => ({
      id: `${call.id}:stopped`, name: t('TeamCalls.stoppedName', { team: call.squad.name }),
      agent: call.squad.members.find((member) => member.id === call.squad.leaderId)?.agent ?? 'claude',
      profileId: call.squad.members.find((member) => member.id === call.squad.leaderId)?.profileId,
      note: t(call.state === 'paused' ? 'TeamCalls.pausedNote' : 'TeamCalls.stoppedNote'), open: () => selectTask(call.taskId), openLabel: t('TeamCalls.openTask')
    }))
  ], [calls, tasks, teams])
  return <AgentRequests waiting={waiting} label={t('AgentRequests.delegationsLabel')} />
}
