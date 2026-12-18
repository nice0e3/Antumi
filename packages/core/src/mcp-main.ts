import { parseArgs } from 'node:util'
import { AntumiToolGroup, RpcError } from '@antumi/protocol'
import { serveMcp } from './mcp-server'
import { antumiHome, writePrivateJson } from '@antumi/protocol/node'
import { runUserMcp } from './user-mcp-launch'
import { serveChannelMcp } from './mcp-channel-tools'

// Antumi's MCP server, a process of its own that an agent starts over stdio: core configures it
// for every chat (see mcpCommand), and it reaches core over RPC like any other client.
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    home: { type: 'string' },
    conversation: { type: 'string' },
    'plan-only': { type: 'boolean' },
    history: { type: 'boolean' },
    'no-todos': { type: 'boolean' },
    // Comma-separated groups of tools the user turned off (AntumiToolGroup); one it does not know is ignored.
    off: { type: 'string' },
    'ready-file': { type: 'string' },
    // The ready file is written once the client has listed the tools rather than once it connects.
    'ready-on-list': { type: 'boolean' },
    // One of the user's MCP servers, started in its place (see runUserMcp), with only its
    // read-only tools under --read-only.
    run: { type: 'string' },
    // channel: for a conversation opened for a chat platform's asker, only the tools it may have.
    'tool-set': { type: 'string' },
    'read-only': { type: 'boolean' }
  }
})

// Speaks MCP on stdout, so nothing else may print there.
const readyFile = values['ready-file']
const ready = readyFile ? () => writePrivateJson(readyFile, { ready: true }) : undefined
const onList = values['ready-on-list']
const off = (values.off ?? '').split(',').flatMap((each) => {
  const group = AntumiToolGroup.safeParse(each.trim())
  return group.success ? [group.data] : []
})
const channelConversation = values['tool-set'] === 'channel' ? values.conversation : undefined
// An unknown tool set serves nothing rather than everything.
const served = values['tool-set'] !== undefined
  ? channelConversation ? serveChannelMcp(values.home, channelConversation, ready) : Promise.reject(new Error(`unknown tool set ${values['tool-set']}`))
  : values.run
  ? runUserMcp(values.home ?? antumiHome(), values.run, values['read-only'])
  : serveMcp(values.home, values.conversation, values['plan-only'], onList ? undefined : ready, values.history, !values['no-todos'], onList ? ready : undefined, off)
served.catch((error: unknown) => {
  const reason = error instanceof RpcError && error.reason ? ` (${error.reason})` : ''
  console.error(`antumi mcp: ${error instanceof Error ? error.message : String(error)}${reason}`)
  process.exitCode = 1
})
