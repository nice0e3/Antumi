import { describe, expect, it } from 'vitest'
// The rules the ArkTS preview handler runs on; kept in plain TypeScript so they run here.
import { filePreviewPath, isPreviewUrl, previewHeaders, previewMimeType } from '../../entry/src/main/ets/host/FilePreview'

describe('filePreviewPath', () => {
  it('names the file the renderer asked for', () => {
    expect(filePreviewPath('antumi-preview://file/Users/me/My%20Shots/%231.png')).toBe('/Users/me/My Shots/#1.png')
  })

  it('drops the cache-busting query the renderer appends', () => {
    expect(filePreviewPath('antumi-preview://file/home/me/shot.png?v=1712')).toBe('/home/me/shot.png')
  })

  it('refuses another scheme or another host', () => {
    expect(filePreviewPath('https://example.com/a.png')).toBeNull()
    expect(filePreviewPath('antumi-preview://other/a.png')).toBeNull()
  })

  it('refuses a name that is not an absolute path', () => {
    expect(filePreviewPath('antumi-preview://file')).toBeNull()
  })
})

describe('isPreviewUrl', () => {
  it('matches only the preview scheme and file host', () => {
    expect(isPreviewUrl('antumi-preview://file/home/me/a.png')).toBe(true)
    expect(isPreviewUrl('antumi-preview://elsewhere/home/me/a.png')).toBe(false)
    expect(isPreviewUrl('http://127.0.0.1:1234/')).toBe(false)
  })
})

describe('previewMimeType', () => {
  it('names the type of the file it serves', () => {
    expect(previewMimeType('/home/me/shot.png')).toBe('image/png')
    expect(previewMimeType('/home/me/page.html')).toBe('text/html; charset=utf-8')
    expect(previewMimeType('/home/me/unknown.bin')).toBe('application/octet-stream')
    expect(previewMimeType('/home/me/no-extension')).toBe('application/octet-stream')
  })
})

describe('previewHeaders', () => {
  it('keeps the page reachable only through the preview scheme', () => {
    const headers = previewHeaders()
    const csp = headers.find((header) => header.headerKey === 'Content-Security-Policy')
    expect(csp?.headerValue).toContain("default-src 'none'")
    expect(csp?.headerValue).toContain('connect-src \'none\'')
  })

  it('forbids caching and type sniffing', () => {
    const headers = previewHeaders()
    expect(headers.find((header) => header.headerKey === 'Cache-Control')?.headerValue).toBe('no-store')
    expect(headers.find((header) => header.headerKey === 'X-Content-Type-Options')?.headerValue).toBe('nosniff')
  })
})
