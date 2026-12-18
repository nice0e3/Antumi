// Pi and omp load standalone JavaScript extensions.
export const READ_ONLY_COMMAND_SOURCE = String.raw`
const READ_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'rg', 'grep', 'tree', 'file', 'stat', 'which', 'du', 'df'])
const GIT_READS = new Set(['log', 'diff', 'show', 'status', 'blame', 'rev-parse', 'ls-files', 'grep', 'branch'])
const FIND_ACTIONS = /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/
const SEARCH_PREFIX = /^[ \t]*(?:rg(?:[ \t]+-[iSFnHovwxlcs]+)*|grep(?:[ \t]+-[EFinHovwxlcrs]+)*)(?:[ \t]+(-e|--))?[ \t]+/
const DOUBLE_QUOTED_PATTERN = /^"([^"|]*\|[^"]*)"/
const SINGLE_QUOTED_PATTERN = /^'([^'|]*\|[^']*)'/
const SEARCH_PATHS = /^(?:[ \t]+(?:[\p{L}\p{N}_./][\p{L}\p{N}_./-]*|"(?!-)[^"|]+"|'(?!-)[^'|]+'))*[ \t]*$/u

function readOnlySearch(command) {
  const windows = process.platform === 'win32'
  // Require quoting that also works when the Windows shell is cmd.exe.
  if (windows && /['%!‘’“”]/.test(command)) return false
  const prefix = SEARCH_PREFIX.exec(command)
  if (!prefix) return false
  const args = command.slice(prefix[0].length)
  const pattern = DOUBLE_QUOTED_PATTERN.exec(args) || SINGLE_QUOTED_PATTERN.exec(args)
  if (!pattern || (!prefix[1] && pattern[1].startsWith('-'))) return false
  return SEARCH_PATHS.test(args.slice(pattern[0].length))
}

function readOnlyCommand(command) {
  if (typeof command !== 'string' || /[;&<>\x60$\\\r\n\0]/.test(command)) return false
  if (command.includes('|')) return readOnlySearch(command)
  if (!/^(?:[^'"]|"[^"]*"|'[^']*')*$/.test(command)) return false
  const words = command.trim().split(/\s+/)
  if (words[0] === 'git') return GIT_READS.has(words[1]) && (words[1] !== 'branch' || words.length === 2)
  if (words[0] === 'find') return !words.some((word) => FIND_ACTIONS.test(word))
  return READ_COMMANDS.has(words[0])
}
`
