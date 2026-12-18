import { isPlanApproval, withoutQuoteMarkers, type ChatItem, type ConversationStage, type RpcConnection } from '@antumi/protocol'
import { isAgentCallDelivery } from './agent-calls'
import { chatPageCursor, olderChatParams, saidText, watchChatParams } from './chat-state'
import { t } from './i18n'
import { agentLabel } from './labels'

export async function readTaskChatMarkdown(rpc: RpcConnection, id: string, title: string): Promise<string> {
  const params = watchChatParams(rpc, id)
  let page = await rpc.call('conversations.chatItems', params)
  const pages = [page.items]
  for (let cursor = chatPageCursor(page); cursor; cursor = chatPageCursor(page)) {
    page = await rpc.call('conversations.chatItems', { ...params, ...olderChatParams(cursor) })
    if (chatPageCursor(page) === cursor) throw new Error(t('TaskActions.chatChangedDuringExport'))
    pages.push(page.items)
  }
  const stages = await rpc.call('conversations.stages', { id })
  return taskChatMarkdown(title, pages.reverse().flat(), stages)
}

function messageBody(item: ChatItem): string {
  if (item.kind === 'assistant') return item.text
  if (item.kind === 'approval' && isPlanApproval(item)) return item.detail ?? ''
  if (item.kind !== 'user' || item.delivery === 'undelivered' || isAgentCallDelivery(item)) return ''
  const text = withoutQuoteMarkers(saidText(item.text))
  const images = item.images.length ? t('TaskActions.exportedImages', { count: item.images.length }) : ''
  return [text, images].filter(Boolean).join('\n\n')
}

// Each message has its own block so an unfinished fence cannot consume the next heading.
export function taskChatMarkdown(title: string, items: readonly ChatItem[], stages: readonly Pick<ConversationStage, 'id' | 'agent' | 'sessionId' | 'endedAt'>[]): string {
  const stageById = new Map(stages.map((stage) => [stage.id, stage]))
  const sections: { heading: string; quote: string; incomplete: boolean }[] = []
  let stageId: string | undefined
  let lastInTurn: (typeof sections)[number] | undefined
  const finishStage = () => {
    const stage = stageId && stageById.get(stageId)
    // Imported chats may have neither a process nor turn markers.
    if (lastInTurn && stage && (stage.sessionId !== null || stage.endedAt === null)) lastInTurn.incomplete = true
    lastInTurn = undefined
  }
  for (const item of items) {
    if (item.stageId !== stageId) {
      finishStage()
      stageId = item.stageId
    }
    if (item.kind === 'turn') {
      if (lastInTurn) lastInTurn.incomplete = item.state !== 'completed'
      lastInTurn = undefined
      continue
    }
    const body = messageBody(item)
    if (!body.trim()) continue
    const agent = stageById.get(item.stageId)?.agent
    const role = item.kind === 'approval' ? t('TaskActions.exportedPlan') : item.kind
    const heading = [`## #${sections.length + 1} ${role}`, ...(agent ? [agentLabel(agent)] : [])].join(' · ')
    const quote = body.split(/\r\n|\r|\n/).map((line) => line ? `> ${line}` : '>').join('\n')
    lastInTurn = { heading, quote, incomplete: false }
    sections.push(lastInTurn)
  }
  finishStage()
  if (!sections.length) throw new Error(t('TaskActions.noMessagesToExport'))
  const heading = `# ${title.replace(/[\r\n]+/g, ' ').trim()}`
  const incomplete = t('TaskActions.incompleteTurn')
  const blocks = sections.map((section) => `${section.heading}${section.incomplete ? ` · ${incomplete}` : ''}\n\n${section.quote}`)
  return [heading, ...blocks].join('\n\n') + '\n'
}
