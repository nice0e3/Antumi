import { MANAGEMENT_TOOLS, PULL_REQUEST_TOOLS, antumiToolName, isAntumiRequest, isPlanApproval, terminalToolName, type ChatItem } from '@antumi/protocol'
import type { ChatAnswer } from './chat-driver'

// Antumi's tools that reach past it, left to the agent's mode as its own shell and network tools
// are: a shell command, a pull request on the code host, a skill fetched from outside.
const PAST_ANTUMI = new Set<string>([terminalToolName('run'), PULL_REQUEST_TOOLS.create, MANAGEMENT_TOOLS.skillInstall])

// An agent asking to call one of Antumi's own tools is allowed for the user: the tool acts inside
// Antumi, which asks the user itself where that is theirs to settle (the site a page opens, through
// a request of its own). Null for anything else: another tool, a plan, a request of Antumi's, one
// already answered, and the tools in PAST_ANTUMI.
export function antumiToolAnswer(item: ChatItem): ChatAnswer | null {
  if (item.kind !== 'approval' || item.resolution !== null || isPlanApproval(item) || isAntumiRequest(item.requestId)) return null
  const name = antumiToolName(item.tool)
  if (!name || PAST_ANTUMI.has(name)) return null
  const choice = item.choices?.find((each) => each.decision === 'allow')
  return { decision: 'allow', ...(choice ? { choice: choice.id } : {}) }
}
