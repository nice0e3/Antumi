import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { setNewTaskOpen } from '../core-store'
import { NewTaskDialog } from './NewTaskDialog'

vi.mock('./MarkdownEditor', () => ({
  MarkdownEditor: ({ value }: { value: string }) => createElement('textarea', { defaultValue: value })
}))

afterEach(() => setNewTaskOpen(false))

it('shows the task draft details in the editor', () => {
  const details = '先灰度，再全量。'
  setNewTaskOpen(true, { title: '上线计划', details, repos: [], agent: 'claude' })

  expect(renderToStaticMarkup(createElement(NewTaskDialog))).toContain(`<textarea>${details}</textarea>`)
})
