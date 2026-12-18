import { beforeEach, describe, expect, it } from 'vitest'
import { setPreference, usePreferences } from './preferences'
import { assignProjectMarks, suggestProjectMonogram } from './project-marks'
import { renameProject } from './project-names'

beforeEach(() => {
  setPreference('projectMarks', {})
  setPreference('projectNames', {})
  setPreference('projectColors', {})
})

describe('suggestProjectMonogram', () => {
  it('takes the first and last words\' initials, or a word\'s first two letters, or one CJK character', () => {
    expect(suggestProjectMonogram('todo-web')).toBe('TW')
    expect(suggestProjectMonogram('antumi-launch-film')).toBe('AF')
    expect(suggestProjectMonogram('orca')).toBe('OR')
    expect(suggestProjectMonogram('CodePilot')).toBe('CP')
    expect(suggestProjectMonogram('OpenMausBot')).toBe('OB')
    expect(suggestProjectMonogram('x')).toBe('X')
    expect(suggestProjectMonogram('移动端')).toBe('移')
    expect(suggestProjectMonogram('---')).toBe('?')
  })

  it('falls back to the name\'s other letters, consonants first, when those are taken', () => {
    expect(suggestProjectMonogram('todo-worker', new Set(['TW']))).toBe('TO')
    expect(suggestProjectMonogram('orca', new Set(['OR']))).toBe('OC')
    expect(suggestProjectMonogram('移动端', new Set(['移']))).toBe('动')
  })
})

describe('assignProjectMarks', () => {
  it('gives each project letters no earlier project shows, and keeps them', () => {
    assignProjectMarks(['/work/todo-web', '/work/api-server'])
    assignProjectMarks(['/work/todo-worker', '/work/todo-web'])
    const marks = usePreferences.getState().projectMarks
    expect(marks['/work/todo-web']).toEqual({ name: 'todo-web', text: 'TW' })
    expect(marks['/work/api-server']).toEqual({ name: 'api-server', text: 'AS' })
    expect(marks['/work/todo-worker']).toEqual({ name: 'todo-worker', text: 'TO' })
  })

  it('redraws the letters of a renamed project', () => {
    assignProjectMarks(['/work/api'])
    renameProject('/work/api', 'Billing')
    assignProjectMarks(['/work/api'])
    expect(usePreferences.getState().projectMarks['/work/api']).toEqual({ name: 'Billing', text: 'BI' })
  })
})
