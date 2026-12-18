import { describe, expect, it } from 'vitest'
import { agentPageSection, agentPageSections, type AgentPageActivity, type AgentPageSupport } from './agent-page-sections'

const all: AgentPageSupport = { home: true, work: true, routines: true, channels: true, memory: true }
const quiet: AgentPageActivity = { home: false, work: false, routines: false, channels: false }
const every = ['config', 'home', 'work', 'routines', 'channels', 'memory'] as const

describe('agentPageSections', () => {
  it.each([
    ['every section this core and agent support, configuration first', all, every],
    ['the same for an agent being made, with nothing on yet', all, every],
    ['none of an ability this core lacks', { ...all, home: false, routines: false }, ['config', 'work', 'channels', 'memory']],
    ['no memory where it is not kept', { ...all, memory: false }, ['config', 'home', 'work', 'routines', 'channels']],
    ['configuration alone on a core with none of them', { home: false, work: false, routines: false, channels: false, memory: false }, ['config']]
  ] as const)('%s', (_name, support, sections) => {
    expect(agentPageSections(support)).toEqual(sections)
  })
})

describe('agentPageSection', () => {
  it.each([
    ['the one picked, where listed', every, 'memory', quiet, 'memory'],
    ['the one picked, though nothing goes on there', every, 'routines', quiet, 'routines'],
    ['configuration for a new agent, or one with nothing going on', every, null, quiet, 'config'],
    ['its home conversation first', every, null, { ...quiet, home: true, work: true }, 'home'],
    ['the first ability with something going on', every, null, { ...quiet, routines: true, channels: true }, 'routines'],
    ['chat platforms where only they have something', every, null, { ...quiet, channels: true }, 'channels'],
    ['past an ability the page does not list', ['config', 'work', 'memory'], null, { ...quiet, home: true, work: true }, 'work'],
    ['what goes on, for one picked that is not listed', ['config', 'work', 'memory'], 'home', { ...quiet, work: true }, 'work'],
    ['configuration, never memory, for one picked that is not listed', ['config', 'memory'], 'channels', quiet, 'config']
  ] as const)('%s', (_name, sections, picked, activity, opened) => {
    expect(agentPageSection(sections, picked, activity)).toBe(opened)
  })
})
