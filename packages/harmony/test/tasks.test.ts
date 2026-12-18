import { beforeAll, describe, expect, it } from 'vitest'
import { checkCancel as protocolCancel, checkChatResume as protocolChatResume, checkMove as protocolMove, checkStart as protocolStart,
  type Task as ProtocolTask, type TaskStatus } from '@antumi/protocol'
import { checkCancel, checkChatResume, checkMove, checkStart, parseTask, type Task } from '../entry/src/main/ets/model/task'
import { newTaskMode, offersStartChoice, startBlockerOf, startModeOf } from '../entry/src/main/ets/model/task-start'
import { taskActions, taskByline, taskMenu } from '../entry/src/main/ets/model/task-board'
import { parseAgentProfile, type AgentProfile } from '../entry/src/main/ets/model/agents'
import { MAX_IMAGE_NAME_LENGTH, NEW_IMAGE_LIMIT, carriedAttachments, filesOffered, imageRoom, taskImageRefs, type NewImage, type PickedFile } from '../entry/src/main/ets/model/new-attachments'
import { MAX_CHAT_IMAGES, MAX_IMAGE_NAME_LENGTH as PROTOCOL_NAME_LENGTH } from '@antumi/protocol'
import { useResourceWords } from './words'

// A task's page and the new page's task side, as the Android app's task-start.test.ts,
// task-board.test.ts and new-attachments.test.ts state them; the rules ported from protocol are
// checked against protocol itself.

beforeAll(() => useResourceWords())

let next = 0
function raw(overrides: Partial<ProtocolTask> = {}): ProtocolTask {
  next += 1
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    title: 'Coupon check', details: '', status: 'pending',
    repos: [{ path: '/shop', worktreePath: null, branch: null, startRef: null, start: null }],
    dependsOn: [], agent: 'claude', slug: null, derivedFrom: null, abandonReason: null, attempts: [],
    source: null, sourceSnapshot: null, images: [], awaitingInput: false, conversationId: null, plan: null,
    launch: {}, createdAt: 0, updatedAt: 0,
    ...overrides
  }
}

function task(overrides: Partial<ProtocolTask> = {}): Task {
  const parsed = parseTask(JSON.parse(JSON.stringify(raw(overrides))))
  if (parsed === null) throw new Error('unparsed')
  return parsed
}

const held = (...tasks: Task[]) => new Map(tasks.map((each) => [each.id, each]))

describe('the task rules, as protocol has them', () => {
  const statuses: TaskStatus[] = ['pending', 'running', 'review', 'done', 'abandoned']
  const shapes: Partial<ProtocolTask>[] = [
    {}, { repos: [] }, { agent: null }, { conversationId: 'c1' }, { squadId: 's1' }, { sourceInvestigationOnly: true },
    { conversationId: 'c1', repos: [] }, { conversationId: 'c1', agent: null }
  ]
  const dependencySets: ProtocolTask['status'][][] = [[], ['done'], ['review'], ['done', 'running']]

  it('agree on every status, shape and set of dependencies', () => {
    for (const status of statuses) {
      for (const shape of shapes) {
        for (const set of dependencySets) {
          const dependencies = set.map((each) => raw({ status: each }))
          const theirs = raw({ status, ...shape })
          const ours = parseTask(JSON.parse(JSON.stringify(theirs)))!
          const parsedDependencies = dependencies.map((each) => parseTask(JSON.parse(JSON.stringify(each)))!)
          const label = `${status} ${JSON.stringify(shape)} ${set.join(',')}`
          expect(checkStart(ours, parsedDependencies), label).toBe(protocolStart(theirs, dependencies))
          expect(checkChatResume(ours, parsedDependencies), label).toBe(protocolChatResume(theirs, dependencies))
          expect(checkCancel(ours), label).toBe(protocolCancel(theirs))
          for (const to of statuses) expect(checkMove(ours, to), `${label} → ${to}`).toBe(protocolMove(theirs, to))
        }
      }
    }
  })
})

describe('starting a task from the phone', () => {
  const dependency = task({ id: '00000000-0000-4000-8000-0000000000dd', status: 'review' })

  it('plans when the task keeps no mode, and otherwise takes its own', () => {
    expect(startModeOf(task(), new Map())).toBe('plan')
    expect(startModeOf(task({ launch: { permissionMode: 'acceptEdits' } }), new Map())).toBe('acceptEdits')
  })

  it('plans while what the task builds on is not yet accepted', () => {
    const waiting = task({ dependsOn: [dependency.id], launch: { permissionMode: 'acceptEdits' } })
    expect(startModeOf(waiting, held(dependency))).toBe('plan')
    expect(startModeOf(waiting, held({ ...dependency, status: 'done' }))).toBe('acceptEdits')
  })

  it('says why a task cannot start, by the same rules as the computer', () => {
    expect(startBlockerOf(task(), new Map())).toBeNull()
    expect(startBlockerOf(task({ agent: null }), new Map())).toBe('missing-agent')
    expect(startBlockerOf(task({ repos: [] }), new Map())).toBe('missing-repo')
    expect(startBlockerOf(task({ status: 'running' }), new Map())).toBe('not-pending')
  })
})

describe('how a new task starts', () => {
  it('offers plan or run only where the agent has both', () => {
    expect(offersStartChoice(['ask', 'plan', 'acceptEdits'])).toBe(true)
    expect(offersStartChoice(['ask', 'acceptEdits'])).toBe(false)
    expect(offersStartChoice(['plan'])).toBe(false)
  })

  it('sends no mode to plan first, and a run mode the agent takes to run', () => {
    const modes = ['ask', 'plan', 'acceptEdits']
    expect(newTaskMode('plan', modes, 'acceptEdits')).toBeNull()
    expect(newTaskMode('run', modes, 'acceptEdits')).toBe('acceptEdits')
    expect(newTaskMode('run', modes, 'plan')).toBe('ask')
    expect(newTaskMode('run', ['ask', 'acceptEdits'], 'acceptEdits')).toBeNull()
  })
})

describe('who does a task', () => {
  it('names the saved agent it is given to, else its agent, before its folders', () => {
    const profileId = '00000000-0000-4000-8000-0000000000aa'
    const profile = parseAgentProfile(JSON.parse(JSON.stringify({ id: profileId, name: 'Reviewer', agent: 'claude', updatedAt: 1 })))
    const profiles: AgentProfile[] = profile === null ? [] : [profile]
    expect(profiles).toHaveLength(1)
    expect(taskByline(task({ profileId }), profiles)).toBe('Reviewer · shop')
    expect(taskByline(task({ profileId }), null)).toBe('Claude Code · shop')
    expect(taskByline(task({ agent: null, repos: [] }), null)).toBe('')
  })
})

describe('the actions of a task page', () => {
  const kinds = (each: Task, operates = true) => taskActions(each, held(each), operates).map(({ action, primary }) => `${action}${primary ? '!' : ''}`)

  it('starts a pending task, or opens its planning chat when it cannot start', () => {
    expect(kinds(task())).toEqual(['start!'])
    expect(kinds(task({ repos: [], conversationId: 'c1' }))).toEqual(['open!'])
    expect(kinds(task({ repos: [] }))).toEqual([])
  })

  it('opens the chat of a running task', () => {
    expect(kinds(task({ status: 'running', conversationId: 'c1' }))).toEqual(['open!'])
  })

  it('sends back or accepts one under review', () => {
    expect(kinds(task({ status: 'review', conversationId: 'c1' }))).toEqual(['sendBack', 'accept!'])
    expect(kinds(task({ status: 'review' }))).toEqual(['accept!'])
  })

  it('only reopens the chat of a finished one', () => {
    expect(kinds(task({ status: 'done', conversationId: 'c1' }))).toEqual(['open'])
    expect(kinds(task({ status: 'abandoned' }))).toEqual([])
  })

  it('offers nothing to a phone that only views', () => {
    expect(kinds(task({ status: 'review', conversationId: 'c1' }), false)).toEqual([])
    expect(taskMenu(task(), false)).toEqual([])
  })

  it('keeps closing by hand and cancelling behind the menu', () => {
    expect(taskMenu(task(), true)).toEqual(['markDone', 'cancel'])
    expect(taskMenu(task({ status: 'review' }), true)).toEqual(['cancel'])
    expect(taskMenu(task({ status: 'done' }), true)).toEqual([])
  })
})

describe('the new page\'s attachments', () => {
  const image = (id: string, name = `${id}.png`): NewImage => ({ id, width: 10, height: 10, name })
  const file: PickedFile = { uri: 'file://docs/storage/notes.txt', name: 'notes.txt', size: 12 }

  it('has protocol\'s limits', () => {
    expect(NEW_IMAGE_LIMIT).toBe(MAX_CHAT_IMAGES)
    expect(MAX_IMAGE_NAME_LENGTH).toBe(PROTOCOL_NAME_LENGTH)
  })

  it('never carries more pictures than either side takes, nor picks more than fit', () => {
    const many = Array.from({ length: NEW_IMAGE_LIMIT + 2 }, (_, index) => image(String(index)))
    expect(carriedAttachments('task', true, many, []).images).toHaveLength(NEW_IMAGE_LIMIT)
    expect(carriedAttachments('conversation', true, many, []).images).toHaveLength(NEW_IMAGE_LIMIT)
    expect(imageRoom([image('a')], 2)).toBe(NEW_IMAGE_LIMIT - 3)
    expect(imageRoom(many, 0)).toBe(0)
  })

  it('carries pictures and files to a new conversation where the computer takes files', () => {
    expect(carriedAttachments('conversation', true, [image('a')], [file])).toEqual({ images: [image('a')], files: [file] })
    expect(filesOffered('conversation', true)).toBe(true)
  })

  it('offers no files where the computer does not take them', () => {
    expect(filesOffered('conversation', false)).toBe(false)
    expect(carriedAttachments('conversation', false, [image('a')], [file]).files).toEqual([])
  })

  it('carries only pictures to a task, keeping files for the conversation side', () => {
    expect(filesOffered('task', true)).toBe(false)
    expect(carriedAttachments('task', true, [image('a')], [file])).toEqual({ images: [image('a')], files: [] })
  })

  it('names a task\'s pictures within the task\'s limit', () => {
    expect(taskImageRefs([image('a', '  shot.png ')])).toEqual([{ id: 'a', name: 'shot.png' }])
    expect(taskImageRefs([image('b', 'x'.repeat(300))])[0]!.name).toHaveLength(MAX_IMAGE_NAME_LENGTH)
  })
})
