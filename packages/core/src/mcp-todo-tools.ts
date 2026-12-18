import { z } from 'zod'
import { turnedOff } from './mcp-setting-gate'
import { openTodoCount, todoGroupMarker, todoItemMarker, todoToolName, TodoOwner, TodoText, TodoTitle, type RpcConnection, type TodoGroup, type TodoToolKind } from '@antumi/protocol'

const argumentsFor = {
  list: z.object({}),
  add: z.object({
    title: TodoTitle,
    note: z.string().trim().max(120).optional(),
    group: z.string().trim().min(1).optional(),
    items: z.array(z.union([TodoText, z.object({ text: TodoText, owner: TodoOwner.optional() })])).min(1).max(30)
  }),
  check: z.object({ group: z.string().trim().min(1), item: z.string().trim().min(1).optional(), done: z.boolean().optional() })
}

const descriptions: Record<TodoToolKind, string> = {
  list:
    '列出这条会话的待办：每组的标题，组里每一项、谁来做、做完没有，都带 id。记新待办前先看，免得重复；要勾掉某项时用它找 id。' +
    '定时任务的会话还列出这条定时任务之前的运行记下、还没做完的，同样不要重复记。只读。',
  add:
    '把要用户之后处理的事记成这条会话的待办，显示在 Antumi 检查器的「待办」里，换轮、重启、移交给别的 Agent 都还在，用户逐项勾掉。' +
    '只记要用户之后去做、或这一轮做不完留到以后的事，你这一轮自己的步骤不要记。' +
    '一组一个标题（如「真机验证」），下面每项一句话说清做什么；同标题、还没做完的组会合并，已有的项不重复记。' +
    'owner：user 要用户去做（默认），agent 是 Agent 能代做。回复里照常说明，记完提一句已记成待办即可。',
  check:
    '把待办里的一项标成已完成（或改回未完成）；不给 item 就是整组。你做完了某一项，或用户说某件事已经办了时用，' +
    `id 来自 ${todoToolName('list')} 或 ${todoToolName('add')} 的结果。`
}

const schemas: Record<TodoToolKind, object> = {
  list: { type: 'object', properties: {}, additionalProperties: false },
  add: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '这一组的标题，几个字' },
      note: { type: 'string', description: '什么时候或为什么，几个字，如「上线前」「可选」' },
      group: { type: 'string', description: '加到已有的组（组 id），可选；不给就按标题找还没做完的同名组，没有就新建' },
      items: {
        type: 'array',
        description: '每项一句话，或 { text, owner }',
        items: {
          anyOf: [
            { type: 'string' },
            { type: 'object', properties: { text: { type: 'string' }, owner: { type: 'string', enum: ['user', 'agent'] } }, required: ['text'], additionalProperties: false }
          ]
        }
      }
    },
    required: ['title', 'items'],
    additionalProperties: false
  },
  check: {
    type: 'object',
    properties: {
      group: { type: 'string', description: '组 id' },
      item: { type: 'string', description: '这一项的 id；不给就是整组' },
      done: { type: 'boolean', description: 'true 标成已完成（默认），false 改回未完成' }
    },
    required: ['group'],
    additionalProperties: false
  }
}

const OWNER: Record<TodoGroup['items'][number]['owner'], string> = { user: '要用户做', agent: 'Agent 可做' }

// The list as the model reads it: every group and item, with the ids it needs to act on them.
export function todosText(groups: readonly TodoGroup[]): string {
  if (groups.length === 0) return '这条会话还没有待办。'
  const head = `共 ${groups.length} 组，${openTodoCount(groups)} 项未完成：`
  const blocks = groups.map((group) => [
    `## ${group.title}${group.note ? ` · ${group.note}` : ''}${todoGroupMarker(group.id)}`,
    ...group.items.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text} · ${OWNER[item.owner]}${todoItemMarker(item.id)}`)
  ].join('\n'))
  return [head, ...blocks].join('\n\n')
}

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean }
const result = (text: string, isError = false): ToolResult => ({ content: [{ type: 'text', text }], isError })

// What the routine's other runs left undone: no ids, as they are not this conversation's to tick.
export function earlierRunsText(groups: readonly TodoGroup[]): string {
  return [`这条定时任务之前的运行记下、还没做完的待办（不要重复记）：`, ...groups.map((group) => [
    `## ${group.title}${group.note ? ` · ${group.note}` : ''}`,
    ...group.items.map((item) => `- ${item.text} · ${OWNER[item.owner]}`)
  ].join('\n'))].join('\n\n')
}

// The to-do tools, acting on this one conversation's list in core.
export function todoToolsOverCore(withCore: <T>(action: (rpc: RpcConnection) => Promise<T>) => Promise<T>, conversationId: string) {
  const run = async (kind: TodoToolKind, raw: Record<string, unknown>): Promise<ToolResult> => {
    const args = argumentsFor[kind].safeParse(raw)
    if (!args.success) return result(`参数不对：${args.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
    try {
      const off = await withCore((rpc) => turnedOff(rpc, 'userTodos'))
      if (off) return result(off, true)
      if (kind === 'list') {
        const { own, earlier } = await withCore(async (rpc) => ({
          own: await rpc.call('todos.list', { id: conversationId }),
          earlier: rpc.features.includes('routine-todos') ? await rpc.call('todos.routineOpen', { id: conversationId }) : []
        }))
        return result([todosText(own), ...(earlier.length > 0 ? [earlierRunsText(earlier.flatMap((entry) => entry.groups))] : [])].join('\n\n'))
      }
      if (kind === 'add') {
        const { title, note, group, items } = argumentsFor.add.parse(raw)
        const groups = await withCore((rpc) => rpc.call('todos.add', {
          id: conversationId,
          title,
          ...(note !== undefined ? { note } : {}),
          ...(group !== undefined ? { groupId: group } : {}),
          items: items.map((item) => (typeof item === 'string' ? { text: item, owner: 'user' as const } : { text: item.text, owner: item.owner ?? 'user' }))
        }))
        return result(`已记成待办，用户在检查器的「待办」里能看到。\n\n${todosText(groups)}`)
      }
      const { group, item, done } = argumentsFor.check.parse(raw)
      const groups = await withCore((rpc) => rpc.call('todos.check', { id: conversationId, groupId: group, ...(item !== undefined ? { itemId: item } : {}), done: done ?? true }))
      return result(todosText(groups))
    } catch (error) {
      return result(`没能完成：${error instanceof Error ? error.message : String(error)}`, true)
    }
  }
  return (['list', 'add', 'check'] as const).map((kind) => ({
    spec: {
      name: todoToolName(kind),
      title: kind === 'list' ? '查看待办' : kind === 'add' ? '记下待办' : '勾掉待办',
      description: descriptions[kind],
      inputSchema: schemas[kind],
      annotations: { readOnlyHint: kind === 'list', destructiveHint: false, idempotentHint: kind !== 'add', openWorldHint: false }
    },
    run: (raw: Record<string, unknown>) => run(kind, raw)
  }))
}
