import { isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocale } from '../i18n'
import { usePreferences } from '../preferences'
import { PROJECT_COLORS } from '../project-colors'
import { MenuItem, MenuRadioItem, MenuSubmenu } from './ContextMenu'
import { metaProjects, ProjectContextMenu } from './ConversationList'

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useState: <T>(initial: T) => [initial, vi.fn()] }
})

vi.mock('../preferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../preferences')>()
  return {
    ...actual,
    usePreferences: Object.assign(
      <T>(selector: (state: ReturnType<typeof actual.usePreferences.getState>) => T) => selector(actual.usePreferences.getState()),
      actual.usePreferences
    )
  }
})

function collect(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out)
  } else if (isValidElement<{ children?: ReactNode }>(node)) {
    out.push(node)
    collect(node.props.children, out)
  }
  return out
}

beforeEach(() => {
  setLocale('zh-CN')
  usePreferences.setState(usePreferences.getInitialState(), true)
})

describe('metaProjects', () => {
  it('leaves the primary project to its heading, naming only the others it reaches', () => {
    expect(metaProjects(['/code/antumi', '/code/orca', '/code/multica'], true)).toBe('+orca、multica')
    expect(metaProjects(['/code/antumi'], true)).toBeNull()
    expect(metaProjects([], true)).toBeNull()
    expect(metaProjects(['/code/antumi', '/code/orca'], false)).toBe('antumi、orca')
    expect(metaProjects([], false)).toBe('无项目')
  })
})

describe('ProjectContextMenu', () => {
  it('offers project color choices alongside rename and updates preferences immediately', () => {
    const onRename = vi.fn()
    const onClose = vi.fn()
    const render = () => ProjectContextMenu({ path: '/code/antumi/', at: { x: 10, y: 20 }, conversations: [], onRename, onClose })

    const items = collect(render())
    const rename = items.find((node): node is ReactElement<ComponentProps<typeof MenuItem>> => node.type === MenuItem)
    const submenu = items.find((node): node is ReactElement<ComponentProps<typeof MenuSubmenu>> => node.type === MenuSubmenu)
    const radios = items.filter((node): node is ReactElement<ComponentProps<typeof MenuRadioItem>> => node.type === MenuRadioItem)

    expect(rename?.props.label).toBe('重命名项目')
    expect(submenu?.props.label).toBe('项目颜色')
    expect(submenu?.props.value).toBe('默认颜色')
    expect(radios).toHaveLength(PROJECT_COLORS.length + 1)
    expect(radios[0]?.props.label).toBe('默认颜色')
    expect(radios[0]?.props.checked).toBe(true)

    const purple = radios.find((node) => node.props.label === '紫色')
    purple?.props.onSelect()
    expect(usePreferences.getState().projectColors).toEqual({ '/code/antumi': 'purple' })
    expect(onClose).toHaveBeenCalledTimes(1)

    const updated = collect(render())
    const updatedSubmenu = updated.find((node): node is ReactElement<ComponentProps<typeof MenuSubmenu>> => node.type === MenuSubmenu)
    const updatedRadios = updated.filter((node): node is ReactElement<ComponentProps<typeof MenuRadioItem>> => node.type === MenuRadioItem)
    expect(updatedSubmenu?.props.value).toBe('紫色')
    expect(updatedRadios.find((node) => node.props.label === '紫色')?.props.checked).toBe(true)

    updatedRadios[0]?.props.onSelect()
    expect(usePreferences.getState().projectColors).toEqual({})
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
