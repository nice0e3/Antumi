import { describe, expect, it } from 'vitest'
import { scopeDirs } from './delegation-scope'

describe('a scoped member\'s directories', () => {
  it('reads them from the caller\'s first project, whole where they lie elsewhere', () => {
    expect(scopeDirs({ scope: ['/work/app/sim', '/work/app', '/work/app-host', '/work/lib/src'] }, ['/work/app', '/work/lib'])).toEqual(['sim', '.', '/work/app-host', '/work/lib/src'])
    expect(scopeDirs({ scope: ['D:\\work\\01\\项目A\\sim'] }, ['D:\\work\\01\\项目A'])).toEqual(['sim'])
    expect(scopeDirs({ scope: null }, ['/work/app'])).toBeNull()
  })
})
