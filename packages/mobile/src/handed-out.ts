import {
  agentQuestionCallIds, conversationAsking, conversationWaiting, deliveredQuestions, forChannels, isHome, openQuestion, taskCallsWaitingOnUser,
  type AgentCall, type AgentKind, type AgentProfile, type ChatItem, type Conversation, type TaskCall
} from '@antumi/protocol'

// What a conversation handed out, as the phone answers for it in the caller's own chat: the
// members and tasks waiting on the user, the questions they asked the caller, and the agents
// themselves. The rules are protocol's, as on the computer.

// One handed-out piece of work whose own conversation waits on the user: an approval or a question
// of its agent's own, answered in the caller's chat with that conversation's request.
export type Waiter = { conversation: Conversation; name: string; agent: AgentKind }

export function waitersOf(id: string, conversations: Readonly<Record<string, Conversation>>, calls: readonly AgentCall[], tasks: readonly TaskCall[]): Waiter[] {
  const waits = (conversation: Conversation | undefined): conversation is Conversation =>
    Boolean(conversation && conversation.archivedAt == null && (conversationWaiting(conversation) || conversationAsking(conversation)))
  const members = Object.values(conversations).filter((conversation) => conversation.parentConversationId === id && waits(conversation))
    .map((conversation) => ({ conversation, name: calls.find((call) => call.conversationId === conversation.id)?.profile.name ?? conversation.title, agent: conversation.agent }))
  const handed = taskCallsWaitingOnUser(tasks).flatMap((call) => {
    const conversation = conversations[call.conversationId]
    return waits(conversation) && !members.some((member) => member.conversation.id === conversation.id) ? [{ conversation, name: call.name, agent: call.agent }] : []
  })
  return [...members, ...handed].sort((a, b) => a.conversation.updatedAt - b.conversation.updatedAt)
}

// A question a member or task asked its caller, as the message handing it over says it. open: the
// one still waiting on an answer, which the user may give in the caller's place.
export type AskedQuestion = { callId: string; parentId: string; name: string; agent: AgentKind | null; text: string; options: readonly string[]; open: { questionId: string } | null }

export function askedIn(item: ChatItem, calls: readonly AgentCall[], tasks: readonly TaskCall[]): AskedQuestion[] {
  const given = item.kind === 'user' ? deliveredQuestions(item.text) : []
  return agentQuestionCallIds(item).flatMap((callId) => {
    const delivered = given.find((each) => each.callId === callId)
    const member = calls.find((each) => each.id === callId)
    const task = tasks.find((each) => each.id === callId)
    const live = member ?? task
    const name = delivered?.name ?? member?.profile.name ?? task?.name
    if (!name) return []
    const waiting = live ? openQuestion(live)?.question ?? null : null
    // The one asked here, while it is the one still open: a later question has a message of its own.
    const open = waiting && (!delivered || delivered.questionId === waiting.id) ? { questionId: waiting.id } : null
    return [{
      callId, parentId: live?.parentId ?? '', name, agent: member?.profile.agent ?? task?.agent ?? null,
      text: delivered?.question ?? waiting?.text ?? '', options: delivered?.options ?? waiting?.options ?? [], open
    }]
  })
}

// The questions members and tasks wait on the user to answer in their caller's place, oldest
// first: what the chat docks above its composer, where a list that jumps cannot make a tap miss.
export function openCallerQuestions(calls: readonly AgentCall[], tasks: readonly TaskCall[]): AskedQuestion[] {
  const open = [
    ...calls.map((live) => ({ live, name: live.profile.name, agent: live.profile.agent })),
    ...tasks.map((live) => ({ live, name: live.name, agent: live.agent }))
  ].flatMap(({ live, name, agent }) => {
    const waiting = openQuestion(live)?.question
    return waiting ? [{ at: waiting.askedAt, asked: { callId: live.id, parentId: live.parentId, name, agent, text: waiting.text, options: waiting.options, open: { questionId: waiting.id } } }] : []
  })
  return open.sort((a, b) => a.at - b.at).map(({ asked }) => asked)
}

// The next task whose review card is shown after the one named, wrapping; the oldest when none is.
export function nextReviewId(ids: readonly string[], shown: string | null): string | null {
  if (!ids.length) return null
  return ids[(shown === null ? 0 : ids.indexOf(shown) + 1) % ids.length] ?? null
}

// The saved agents a phone lists: the user's own, not archived; one that only answers on chat
// platforms has no conversation of the user's to go to.
export function listedAgents(profiles: readonly AgentProfile[]): AgentProfile[] {
  return profiles.filter((profile) => profile.archivedAt === null && !forChannels(profile)).sort((a, b) => a.name.localeCompare(b.name))
}

// Its home conversation, where the phone has it and it is still its home (isHome): one archived,
// or opened while the agent ran otherwise, is not, and only the computer opens another.
export function homeOf(profile: AgentProfile, conversations: Readonly<Record<string, Conversation>>): Conversation | null {
  const home = profile.homeConversationId ? conversations[profile.homeConversationId] : undefined
  return home && isHome(home, profile) ? home : null
}
