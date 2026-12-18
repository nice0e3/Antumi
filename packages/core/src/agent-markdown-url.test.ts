import { describe, expect, it } from 'vitest'
import { fetchAgentMarkdown, rawMarkdownUrl } from './agent-markdown-url'

const reply = (body: ConstructorParameters<typeof Response>[0], init: ResponseInit & { url?: string } = {}) => {
  const response = new Response(body, init)
  if (init.url) Object.defineProperty(response, 'url', { value: init.url })
  return response
}
const fake = (response: Response): typeof fetch => async () => response

describe('rawMarkdownUrl', () => {
  it('rewrites file pages to raw links', () => {
    expect(rawMarkdownUrl('https://github.com/o/r/blob/main/agents/a.md').href).toBe('https://raw.githubusercontent.com/o/r/main/agents/a.md')
    expect(rawMarkdownUrl('https://gitee.com/o/r/blob/master/a.md').href).toBe('https://gitee.com/o/r/raw/master/a.md')
    expect(rawMarkdownUrl('https://gitlab.com/g/s/r/-/blob/main/a.md').href).toBe('https://gitlab.com/g/s/r/-/raw/main/a.md')
  })
  it('keeps other https links', () => {
    expect(rawMarkdownUrl('https://raw.githubusercontent.com/o/r/main/a.md').href).toBe('https://raw.githubusercontent.com/o/r/main/a.md')
    expect(rawMarkdownUrl('https://example.com/a.md').href).toBe('https://example.com/a.md')
  })
  it('rejects non-https and non-file links', () => {
    expect(() => rawMarkdownUrl('http://example.com/a.md')).toThrow(expect.objectContaining({ reason: 'markdown-url-invalid' }))
    expect(() => rawMarkdownUrl('javascript:alert(1)')).toThrow(expect.objectContaining({ reason: 'markdown-url-invalid' }))
    expect(() => rawMarkdownUrl('nope')).toThrow(expect.objectContaining({ reason: 'markdown-url-invalid' }))
    expect(() => rawMarkdownUrl('https://github.com/o/r/tree/main/agents')).toThrow(expect.objectContaining({ reason: 'markdown-url-not-file' }))
    expect(() => rawMarkdownUrl('https://github.com/o/r')).toThrow(expect.objectContaining({ reason: 'markdown-url-not-file' }))
  })
})

describe('fetchAgentMarkdown', () => {
  it('returns the text, file name and fetched url', async () => {
    const result = await fetchAgentMarkdown('https://github.com/o/r/blob/main/a%20b.md', fake(reply('---\nname: x\n---\nhi')))
    expect(result).toEqual({ text: '---\nname: x\n---\nhi', name: 'a b.md', url: 'https://raw.githubusercontent.com/o/r/main/a%20b.md' })
  })
  it('rejects an HTTP error', async () => {
    await expect(fetchAgentMarkdown('https://example.com/a.md', fake(reply('no', { status: 404 })))).rejects.toMatchObject({ reason: 'markdown-url-failed', message: 'HTTP 404' })
  })
  it('stops reading past the cap', async () => {
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(new Uint8Array(64 * 1024).fill(97))
      }
    })
    await expect(fetchAgentMarkdown('https://example.com/a.md', fake(reply(body)))).rejects.toMatchObject({ reason: 'markdown-url-too-large' })
    expect(pulled).toBeLessThan(10)
  })
  it('rejects a body with NUL bytes', async () => {
    await expect(fetchAgentMarkdown('https://example.com/a.md', fake(reply(new Uint8Array([97, 0, 98]))))).rejects.toMatchObject({ reason: 'markdown-url-not-text' })
  })
  it('rejects a redirect to http', async () => {
    await expect(fetchAgentMarkdown('https://example.com/a.md', fake(reply('x', { url: 'http://example.com/a.md' })))).rejects.toMatchObject({ reason: 'markdown-url-invalid' })
  })
  it('reports a network error', async () => {
    const failing: typeof fetch = async () => { throw new Error('ECONNRESET') }
    await expect(fetchAgentMarkdown('https://example.com/a.md', failing)).rejects.toMatchObject({ reason: 'markdown-url-failed', message: 'ECONNRESET' })
  })
})
