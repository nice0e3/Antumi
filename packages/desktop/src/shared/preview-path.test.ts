import { describe, expect, it } from 'vitest'
import { decodePreviewRequestPath, isNetworkSharePath } from './preview-path'

describe('preview path decoding', () => {
  it('detects UNC paths across forward, back, and mixed Windows separators', () => {
    for (const share of ['//server/share/a.png', '\\\\server\\share\\a.png', '/\\server/share/a.png', '\\/server\\share\\a.png']) {
      expect(isNetworkSharePath(share)).toBe(true)
    }
    for (const local of ['/Users/me/a.png', 'C:/Users/me/a.png', 'C:\\Users\\me\\a.png', '\\\\wsl$\\Ubuntu\\a.png', '//wsl.localhost/Ubuntu/a.png']) {
      expect(isNetworkSharePath(local)).toBe(false)
    }
  })

  it('decodes valid local POSIX and Windows preview URLs including escaped characters', () => {
    expect(decodePreviewRequestPath('antumi-preview://file/Users/me/My%20Shots/%231.png', false)).toBe('/Users/me/My Shots/#1.png')
    expect(decodePreviewRequestPath('antumi-preview://file/C:/Users/me/My%20Shots/%231.png', true)).toBe('C:/Users/me/My Shots/#1.png')
    expect(decodePreviewRequestPath('antumi-preview://file/home/me/a.png', true)).toBe('/home/me/a.png')
    expect(decodePreviewRequestPath('antumi-preview://file//wsl.localhost/Ubuntu/home/me/a.png', true)).toBe('//wsl.localhost/Ubuntu/home/me/a.png')
  })

  it('rejects preview URLs that normalize or decode into UNC paths', () => {
    const blocked = [
      'antumi-preview://other/Users/me/a.png',
      'antumi-preview://file//evil.example/share/a.png',
      'antumi-preview://file/%2Fevil.example/share/a.png',
      'antumi-preview://file/%5Cevil.example/share/a.png',
      'antumi-preview://file/a/..//evil.example/share/a.png',
      'antumi-preview://file/a/../%5Cevil.example/share/a.png',
      'antumi-preview://file/a/%2e%2e//evil.example/share/a.png',
      'antumi-preview://file/a/..%2F/evil.example/share/a.png',
      'antumi-preview://file/a/..%5C/evil.example/share/a.png',
      'antumi-preview://file/%23dir/..//evil.example/share/a.png',
      'antumi-preview://file/C:/../..//evil.example/share/a.png',
      'antumi-preview://file/%E0%A4%A.png'
    ]
    for (const url of blocked) {
      expect(decodePreviewRequestPath(url, false)).toBeNull()
      expect(decodePreviewRequestPath(url, true)).toBeNull()
    }
  })
})
