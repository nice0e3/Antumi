import { describe, expect, it } from 'vitest'
import { MAX_LISTED_AGENT_MARKDOWN } from '@antumi/protocol'
import { listAgentMarkdown } from './agent-markdown-folder'

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), init)
const blobs = (...paths: string[]) => paths.map((path) => ({ path, type: 'blob' }))

function router(routes: Record<string, () => Response>) {
  const calls: string[] = []
  const impl: typeof fetch = async (input) => {
    const url = String(input)
    calls.push(url.replace('https://api.github.com', ''))
    const route = routes[url.replace('https://api.github.com', '')]
    return route ? route() : new Response('{}', { status: 404 })
  }
  return { impl, calls }
}

describe('listAgentMarkdown', () => {
  it('uses the default branch for a repo root', async () => {
    const { impl, calls } = router({
      '/repos/o/r': () => json({ default_branch: 'dev' }),
      '/repos/o/r/git/trees/dev?recursive=1': () => json({ tree: blobs('a.md', 'x/b.markdown', 'c.txt') }),
    })
    const result = await listAgentMarkdown('https://github.com/o/r.git/', impl)
    expect(calls).toEqual(['/repos/o/r', '/repos/o/r/git/trees/dev?recursive=1'])
    expect(result).toEqual({
      files: [
        { path: 'a.md', name: 'a.md', url: 'https://raw.githubusercontent.com/o/r/dev/a.md' },
        { path: 'x/b.markdown', name: 'b.markdown', url: 'https://raw.githubusercontent.com/o/r/dev/x/b.markdown' },
      ],
      truncated: false,
    })
  })

  it('lists a folder of a simple ref', async () => {
    const { impl } = router({ '/repos/o/r/git/trees/main?recursive=1': () => json({ tree: blobs('agents/a.md', 'agents-extra/b.md', 'other/c.md', 'agents/sub/d.md') }) })
    const result = await listAgentMarkdown('https://github.com/o/r/tree/main/agents', impl)
    expect(result.files.map((file) => file.path)).toEqual(['agents/a.md', 'agents/sub/d.md'])
  })

  it('retries a ref with slashes on 404', async () => {
    const { impl, calls } = router({ '/repos/o/r/git/trees/rel%2F1?recursive=1': () => json({ tree: blobs('p/q/a.md', 'z.md') }) })
    const result = await listAgentMarkdown('https://github.com/o/r/tree/rel/1/p/q', impl)
    expect(calls).toEqual(['/repos/o/r/git/trees/rel?recursive=1', '/repos/o/r/git/trees/rel%2F1?recursive=1'])
    expect(result.files).toEqual([{ path: 'p/q/a.md', name: 'a.md', url: 'https://raw.githubusercontent.com/o/r/rel/1/p/q/a.md' }])
  })

  it('gives up after three refs', async () => {
    const { impl, calls } = router({})
    await expect(listAgentMarkdown('https://github.com/o/r/tree/a/b/c/d/e', impl)).rejects.toMatchObject({ reason: 'markdown-folder-not-found' })
    expect(calls).toHaveLength(3)
  })

  it('rejects other links', async () => {
    const { impl } = router({})
    for (const link of ['https://gitlab.com/o/r', 'http://github.com/o/r', 'https://github.com/o/r/blob/main/a.md', 'https://github.com/o', 'https://github.com/o/r/tree', 'nope']) {
      await expect(listAgentMarkdown(link, impl)).rejects.toMatchObject({ reason: 'markdown-folder-invalid' })
    }
  })

  it('drops docs files, .github and non-blobs, and sorts', async () => {
    const { impl } = router({
      '/repos/o/r/git/trees/main?recursive=1': () => json({ tree: [
        ...blobs('z.md', 'README.md', 'sub/readme.MD', 'CHANGELOG.md', 'Contributing.md', 'LICENSE.md', 'CODE_OF_CONDUCT.md', 'SECURITY.md', '.github/a.md', 'x/.github/b.md', 'B.md', 'a.MARKDOWN'),
        { path: 'dir.md', type: 'tree' },
      ] }),
    })
    const result = await listAgentMarkdown('https://github.com/o/r/tree/main', impl)
    expect(result.files.map((file) => file.path)).toEqual(['B.md', 'a.MARKDOWN', 'z.md'])
  })

  it('caps the list and flags truncation', async () => {
    const paths = Array.from({ length: MAX_LISTED_AGENT_MARKDOWN + 5 }, (_, i) => `a${String(i).padStart(3, '0')}.md`)
    const { impl } = router({ '/repos/o/r/git/trees/main?recursive=1': () => json({ tree: blobs(...paths) }) })
    const result = await listAgentMarkdown('https://github.com/o/r/tree/main', impl)
    expect(result.files).toHaveLength(MAX_LISTED_AGENT_MARKDOWN)
    expect(result.truncated).toBe(true)
  })

  it('flags a truncated GitHub tree', async () => {
    const { impl } = router({ '/repos/o/r/git/trees/main?recursive=1': () => json({ tree: blobs('a.md'), truncated: true }) })
    expect(await listAgentMarkdown('https://github.com/o/r/tree/main', impl)).toMatchObject({ truncated: true })
  })

  it('returns no files for an empty folder', async () => {
    const { impl } = router({ '/repos/o/r/git/trees/main?recursive=1': () => json({ tree: blobs('a.md') }) })
    expect(await listAgentMarkdown('https://github.com/o/r/tree/main/none', impl)).toEqual({ files: [], truncated: false })
  })

  it('encodes each path segment of the raw link', async () => {
    const { impl } = router({ '/repos/o/r/git/trees/main?recursive=1': () => json({ tree: blobs('my dir/a#b.md') }) })
    const result = await listAgentMarkdown('https://github.com/o/r/tree/main', impl)
    expect(result.files[0]?.url).toBe('https://raw.githubusercontent.com/o/r/main/my%20dir/a%23b.md')
  })

  it('reports a rate limit', async () => {
    const { impl } = router({ '/repos/o/r/git/trees/main?recursive=1': () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }) })
    await expect(listAgentMarkdown('https://github.com/o/r/tree/main', impl)).rejects.toMatchObject({ reason: 'markdown-folder-rate-limited' })
  })

  it('reports a missing repo and other failures', async () => {
    await expect(listAgentMarkdown('https://github.com/o/r', router({}).impl)).rejects.toMatchObject({ reason: 'markdown-folder-not-found' })
    const { impl } = router({ '/repos/o/r/git/trees/main?recursive=1': () => new Response('{}', { status: 500 }) })
    await expect(listAgentMarkdown('https://github.com/o/r/tree/main', impl)).rejects.toMatchObject({ reason: 'markdown-url-failed', message: 'HTTP 500' })
  })
})
