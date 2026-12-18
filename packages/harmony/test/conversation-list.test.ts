import { beforeAll, describe, expect, it } from 'vitest'
import { parseConversation, type Conversation } from '../entry/src/main/ets/model/conversation'
import { conversationSections, filterConversations, waitingContext, waitingConversations } from '../entry/src/main/ets/model/conversation-rows'
import { conversationListProject, listedProjects, projectDetail } from '../entry/src/main/ets/model/conversation-projects'
import { canArchiveConversation, canManageConversation } from '../entry/src/main/ets/model/conversation-actions'
import { listed, listedConversations } from '../entry/src/main/ets/model/listed-conversations'
import { groupedUnderRoutine } from '../entry/src/main/ets/model/routines'
import { parseSearchHits, plainSnippet } from '../entry/src/main/ets/model/search-snippet'
import { parseTask, type Task } from '../entry/src/main/ets/model/task'
import { useResourceWords } from './words'

// The conversation list's rules, each as the Android app states it in the test beside its rule
// (listed-conversations, conversation-projects, conversation-rows, conversation-actions,
// waiting-items, routines, search-snippet).

beforeAll(() => useResourceWords())

let count = 0
function chat(fields: Record<string, unknown> = {}): Conversation {
  count += 1
  const parsed = parseConversation(JSON.parse(JSON.stringify({ id: `c${count}`, title: 'Chat', agent: 'codex', projectPaths: [], sessionId: 's1', updatedAt: 1, ...fields })))
  if (parsed === null) throw new Error('unparsed')
  return parsed
}

function tasks(entries: Array<[string, Record<string, unknown>]>): Map<string, Task> {
  const map = new Map<string, Task>()
  for (const [id, fields] of entries) map.set(id, parseTask(JSON.parse(JSON.stringify({ id, title: id, status: 'running', repos: [], updatedAt: 1, ...fields })))!)
  return map
}

const waitingChat = { turn: 'awaiting', request: { requestId: 'r1', kind: 'approval', tool: 'Bash', title: 'npm test', decisions: ['allow', 'deny'], open: 1 } }
const askingChat = { turn: 'idle', request: { requestId: 'q1', kind: 'question', tool: null, title: 'Confirm?', decisions: [], open: 1, async: true } }

describe('which conversations the list shows', () => {
  it('shows ordinary and task conversations unless archived', () => {
    expect(listed(chat())).toBe(true)
    expect(listed(chat({ taskId: 't' }))).toBe(true)
    expect(listed(chat({ archivedAt: 10 }))).toBe(false)
  })

  it.each(['done', 'abandoned'])('removes a task chat from the main list when the task becomes %s', (status) => {
    const conversation = chat({ taskId: 't' })
    expect(listed(conversation, 'review')).toBe(true)
    expect(listed(conversation, status)).toBe(false)
    expect(listedConversations([conversation], tasks([['t', { status }]]))).toEqual([])
    expect(listedConversations([conversation], tasks([['t', { status: 'review' }]]))).toEqual([conversation])
  })

  it('always excludes helpers, archived conversations and locked chat platform conversations even when waiting', () => {
    expect(listed(chat({ helperOf: 'x', chat: waitingChat }))).toBe(false)
    expect(listed(chat({ archivedAt: 10, squadRunId: 'x', chat: waitingChat }))).toBe(false)
    expect(listed(chat({ archivedAt: 10, discussionId: 'x', chat: waitingChat }))).toBe(false)
    expect(listed(chat({ channel: { channelId: 'x', platform: 'slack', asker: 'U1', place: 'C1' }, chat: waitingChat }))).toBe(false)
  })

  it('lists an agent\'s open platform conversations', () => {
    expect(listed(chat({ channel: { channelId: 'x', platform: 'slack', asker: 'U1', place: 'C1', open: true } }))).toBe(true)
  })

  it.each(['parentConversationId', 'squadRunId', 'discussionId'])('shows %s members only while they wait on approval or an open async question', (field) => {
    expect(listed(chat({ [field]: 'owner', chat: { turn: 'running' } }))).toBe(false)
    expect(listed(chat({ [field]: 'owner', chat: { turn: 'idle' } }))).toBe(false)
    expect(listed(chat({ [field]: 'owner', sessionId: null, chat: waitingChat }))).toBe(false)
    expect(listed(chat({ [field]: 'owner', chat: waitingChat }))).toBe(true)
    expect(listed(chat({ [field]: 'owner', chat: askingChat }))).toBe(true)
  })

  it('counts as waiting only what it lists, latest first', () => {
    const own = chat({ updatedAt: 2, chat: waitingChat })
    const member = chat({ updatedAt: 3, squadRunId: 'r', chat: askingChat })
    const finished = chat({ updatedAt: 4, taskId: 't', chat: waitingChat })
    const locked = chat({ updatedAt: 5, channel: { channelId: 'x', platform: 'slack', asker: 'U1', place: 'C1' }, chat: waitingChat })
    expect(waitingConversations([own, member, finished, locked], tasks([['t', { status: 'done' }]]))).toEqual([member, own])
  })
})

describe('phone list projects', () => {
  it('puts a task worktree under its primary project and an imported checkout under its original', () => {
    const original = 'C:\\projects\\app'
    const worktree = 'C:\\worktrees\\first\\app'
    const held = tasks([['first-task', { repos: [{ path: original, worktreePath: worktree, branch: null }] }]])
    expect(conversationListProject(chat({ taskId: 'first-task', projectPaths: [worktree] }), held)).toBe(original)
    expect(conversationListProject(chat({ projectPaths: ['/worktrees/feature'], projectGroupPath: '/work/app' }), new Map())).toBe('/work/app')
    expect(conversationListProject(chat(), new Map())).toBeNull()
  })

  it('lists a task chat and any other of one repository as one project, however the task reached it', () => {
    const held = tasks([['linked', { repos: [{ path: '/tmp/app', worktreePath: '/worktrees/linked/app', branch: null }] }]])
    const task = chat({ taskId: 'linked', projectPaths: ['/worktrees/linked/app'], projectGroupPath: '/private/tmp/app' })
    const plain = chat({ projectPaths: ['/tmp/app'], projectGroupPath: '/private/tmp/app' })
    expect(conversationListProject(task, held)).toBe('/private/tmp/app')
    expect(listedProjects([task, plain], held)).toEqual(['/private/tmp/app'])
  })

  it('offers each project once, by folder name, with the same names kept apart by path', () => {
    const conversations = [
      chat({ projectPaths: ['/work/app', '/work/secondary'] }),
      chat({ projectPaths: ['/work/app'] }),
      chat({ projectPaths: ['/else/app'] }),
      chat({ projectPaths: ['/work/alpha'] }),
      chat()
    ]
    const projects = listedProjects(conversations, new Map())
    expect(projects).toEqual(['/work/alpha', '/else/app', '/work/app'])
    expect(projects.map((path) => projectDetail(path, projects))).toEqual(['', '/else/app', '/work/app'])
  })
})

describe('narrowing the list', () => {
  it('narrows to a project and a search by title, folder or chat text', () => {
    const app = chat({ title: 'Fix login', projectPaths: ['/work/app'] })
    const docs = chat({ title: 'Write guide', projectPaths: ['/work/docs'] })
    const hit = chat({ title: 'Other', projectPaths: ['/work/app'] })
    const all = [app, docs, hit]
    expect(filterConversations(all, '/work/app', '', null, new Map())).toEqual([app, hit])
    expect(filterConversations(all, null, 'DOCS', null, new Map())).toEqual([docs])
    expect(filterConversations(all, null, 'login', new Set([hit.id]), new Map())).toEqual([app, hit])
    expect(filterConversations(all, '/work/docs', 'login', null, new Map())).toEqual([])
  })

  it('keeps a routine\'s runs under the routine unless they wait, and lists them all for an older computer', () => {
    const run = chat({ routineId: 'r1' })
    const waiting = chat({ routineId: 'r1', chat: waitingChat })
    expect(groupedUnderRoutine(run, new Set(['r1']))).toBe(true)
    expect(groupedUnderRoutine(waiting, new Set(['r1']))).toBe(false)
    expect(groupedUnderRoutine(run, new Set())).toBe(false)
    expect(groupedUnderRoutine(chat(), new Set(['r1']))).toBe(false)
  })

  it('sorts what it is given into waiting, working and the rest', () => {
    const sections = conversationSections([chat({ updatedAt: 1 }), chat({ updatedAt: 2, chat: waitingChat }), chat({ updatedAt: 3, chat: { turn: 'running' } })])
    expect([sections.waiting.length, sections.running.length, sections.recent.length]).toEqual([1, 1, 1])
  })
})

describe('where a waiting conversation comes from', () => {
  it('names the delegating conversation before the project, and a team\'s or a group chat\'s member as such', () => {
    const waiting = chat({ projectPaths: ['/work/app'], chat: waitingChat })
    expect(waitingContext(waiting, undefined)).toBe('Codex · app')
    expect(waitingContext(waiting, chat({ title: 'Lead' }))).toContain('Lead')
    expect(waitingContext(chat({ projectPaths: ['/work/app'], squadRunId: 'r', chat: waitingChat }), undefined)).toBe('团队成员 · Codex · app')
    expect(waitingContext(chat({ projectPaths: ['/work/app'], discussionId: 'd', chat: waitingChat }), undefined)).toBe('群聊成员 · Codex · app')
  })
})

describe('mobile conversation actions', () => {
  it('leaves task and managed member conversations with their owner', () => {
    for (const field of ['taskId', 'parentConversationId', 'squadRunId', 'discussionId', 'helperOf']) {
      for (const turn of ['idle', 'awaiting']) {
        const member = chat({ [field]: 'owner', chat: { turn } })
        expect(canManageConversation(member), `${field}:${turn}`).toBe(false)
        expect(canArchiveConversation(member), `${field}:${turn}`).toBe(false)
      }
    }
  })

  it('offers deletion during work but waits for an idle agent before archiving', () => {
    expect(canArchiveConversation(chat({ chat: { turn: 'idle' } }))).toBe(true)
    expect(canArchiveConversation(chat({ sessionId: null, chat: null }))).toBe(true)
    for (const turn of ['running', 'awaiting']) {
      const busy = chat({ chat: { turn } })
      expect(canManageConversation(busy)).toBe(true)
      expect(canArchiveConversation(busy)).toBe(false)
    }
    expect(canArchiveConversation(chat({ starting: true, chat: { turn: 'idle' } }))).toBe(false)
    expect(canArchiveConversation(chat({ chat: null }))).toBe(false)
  })
})

describe('a search hit in a list row', () => {
  it('drops the Markdown a row would show as marks', () => {
    expect(plainSnippet('…## 已完成 我把 **待办列表** 的排序改成了按截止日期： - 新增 `sortByDue()`，空日期排在最后…'))
      .toBe('…已完成 我把 待办列表 的排序改成了按截止日期： - 新增 sortByDue()，空日期排在最后…')
    expect(plainSnippet('见 [发布说明](https://example.com/notes) 和 ![截图](shot.png)，~~旧做法~~ __作废__')).toBe('见 发布说明 和 截图，旧做法 作废')
    expect(plainSnippet('```ts const a = 1 ```')).toBe('ts const a = 1')
    expect(plainSnippet('小结 2. 记录了 *夜间模式* 的待办，*a*')).toBe('小结 2. 记录了 夜间模式 的待办，a')
    expect(plainSnippet('## Zebra 小结 新增 `zebraSort()`，见 [说明](https://exa…')).toBe('Zebra 小结 新增 zebraSort()，见 说明…')
  })

  it('reads a table as its cells, and leaves a bar alone where there is no table', () => {
    expect(plainSnippet('…改动如下： | 文件 | 改动 | | --- | --- | | todo.js | 新增排序 | 其余不变…')).toBe('…改动如下： 文件 改动 todo.js 新增排序 其余不变…')
    expect(plainSnippet('| 左 | 右 | |:---|---:| | a | b |')).toBe('左 右 a b')
    expect(plainSnippet('运行 ls | grep foo | wc -l，或 a || b')).toBe('运行 ls | grep foo | wc -l，或 a || b')
  })

  it('leaves what is not a mark as written', () => {
    expect(plainSnippet('a - b > c，issue #12，2 * 3 * 4，snake_case_name')).toBe('a - b > c，issue #12，2 * 3 * 4，snake_case_name')
    expect(plainSnippet('list[0](1)')).toBe('list[0](1)')
    expect(plainSnippet('a*b*c，x * y，*.ts 与 *.md，list[0](1…')).toBe('a*b*c，x * y，*.ts 与 *.md，list[0](1…')
  })

  it('reads the computer\'s hits leniently', () => {
    expect(parseSearchHits([{ conversationId: 'a', snippet: 'x' }, { conversationId: 'b' }, 'junk'])).toEqual([{ conversationId: 'a', snippet: 'x' }])
    expect(parseSearchHits(null)).toBeNull()
  })
})
