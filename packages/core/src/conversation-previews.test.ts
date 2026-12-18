import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConversationPreviews } from './conversation-previews'
import { readCodexVisualization } from './agents/codex/codex-visualizations'

describe('conversation previews', () => {
  let root: string
  let artifacts: string
  let previews: ConversationPreviews
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'antumi-preview-'))
    artifacts = path.join(root, 'first.previews')
    await mkdir(artifacts)
    previews = new ConversationPreviews((id) => [{ path: path.join(root, `${id}.previews`), anchor: root }])
  })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('shares the artifact directory across preview types and checks each page resource', async () => {
    const page = path.join(artifacts, 'report.html')
    const stylesheet = path.join(artifacts, 'report.css')
    const external = path.join(root, 'other.css')
    await Promise.all([writeFile(page, '<main>Report</main>'), writeFile(stylesheet, 'main {}'), writeFile(external, 'body {}')])
    await expect(previews.check('first', page)).resolves.toEqual({ external: false })
    expect((await previews.read('first', page, stylesheet))?.toString()).toBe('main {}')
    await expect(previews.read('first', page, external)).rejects.toMatchObject({ reason: 'visualization-outside-workspace' })
    await expect(previews.check('second', page)).rejects.toMatchObject({ reason: 'visualization-outside-workspace' })
    expect((await readCodexVisualization({ roots: [], threadId: null, startedAt: 0 }, page, [{ path: artifacts, anchor: root }]))?.contents).toBe('<main>Report</main>')
  })

  it('grants exactly the selected file to one conversation across preview types', async () => {
    const page = path.join(root, 'shared.html')
    const sibling = path.join(root, 'other.html')
    await Promise.all([writeFile(page, '<main>Shared</main>'), writeFile(sibling, '<main>Other</main>')])
    await expect(previews.check('first', page)).rejects.toMatchObject({ reason: 'visualization-outside-workspace' })
    await previews.grant('first', page)
    await expect(previews.check('first', page)).resolves.toEqual({ external: true })
    expect((await previews.read('first', page, page))?.toString()).toBe('<main>Shared</main>')
    expect((await readCodexVisualization({ roots: [], threadId: null, startedAt: 0 }, page, [], previews.granted('first', page)))?.contents).toBe('<main>Shared</main>')
    await expect(previews.read('first', page, sibling)).rejects.toMatchObject({ reason: 'visualization-outside-workspace' })
    await expect(previews.check('second', page)).rejects.toMatchObject({ reason: 'visualization-outside-workspace' })
  })

  it('refuses resources below a linked directory', async () => {
    const elsewhere = path.join(root, 'external')
    const page = path.join(artifacts, 'report.html')
    const link = path.join(artifacts, 'linked')
    await mkdir(elsewhere)
    await Promise.all([writeFile(page, '<main>Report</main>'), writeFile(path.join(elsewhere, 'report.css'), 'main {}')])
    await symlink(elsewhere, link, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(previews.read('first', page, path.join(link, 'report.css'))).rejects.toMatchObject({ reason: 'visualization-path-invalid' })
  })
})
