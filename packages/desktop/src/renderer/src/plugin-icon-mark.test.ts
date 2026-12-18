import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { PluginIconMark } from './components/PluginIconMark'

const render = (icon: Parameters<typeof PluginIconMark>[0]['icon']) => renderToStaticMarkup(createElement(PluginIconMark, { icon }))

it('draws a shipped logo as an image in its own colours', () => {
  const data = 'data:image/png;base64,iVBORw0KGgo='
  expect(render({ data })).toBe(`<img class="plugin-icon-image" src="${data}" alt="" draggable="false"/>`)
})

it('draws a path in the text colour as before, and the puzzle piece without an icon', () => {
  const stroke = render({ path: 'M4 10h12' })
  expect(stroke).toContain('viewBox="0 0 20 20"')
  expect(stroke).toContain('stroke="currentColor"')
  expect(stroke).toContain('d="M4 10h12"')
  const solid = render({ path: 'M0 0h24v24H0z', fill: true })
  expect(solid).toContain('viewBox="0 0 24 24"')
  expect(solid).toContain('fill="currentColor"')
  expect(render({ path: 'M4 10h12' })).not.toContain('<img')
  expect(render(null)).toBe(render(undefined))
  expect(render(null)).toContain('<svg')
})
