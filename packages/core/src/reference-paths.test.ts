import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { referencePathIn } from './reference-paths'

describe('referencePathIn', () => {
  const root = path.resolve(path.sep, 'workspace')
  const cwd = path.join(root, 'sub', 'app')
  const ref = path.join(root, 'ref')

  it('catches files inside a reference folder, including names starting with two dots', () => {
    expect(referencePathIn([ref], [path.join(ref, 'a.ts')], cwd)).toBe(path.join(ref, 'a.ts'))
    expect(referencePathIn([ref], [ref], cwd)).toBe(ref)
    expect(referencePathIn([ref], [path.join(ref, '..secret.txt')], cwd)).toBe(path.join(ref, '..secret.txt'))
    expect(referencePathIn([ref], [path.join(ref, '..cache', 'a.ts')], cwd)).toBe(path.join(ref, '..cache', 'a.ts'))
  })

  it('resolves relative paths from the stage cwd instead of the reference folder', () => {
    // A project-relative path must not be mistaken for a file inside the reference folder.
    expect(referencePathIn([ref], ['src/a.ts'], cwd)).toBeNull()
    expect(referencePathIn([ref], ['..notes.ts'], cwd)).toBeNull()
    expect(referencePathIn([ref], [''], cwd)).toBeNull()
    // A relative path from cwd that reaches the reference folder is still caught.
    const toRef = path.join('..', '..', 'ref', 'a.ts')
    const toDotted = path.join('..', '..', 'ref', '..secret.txt')
    expect(referencePathIn([ref], [toRef], cwd)).toBe(toRef)
    expect(referencePathIn([ref], [toDotted], cwd)).toBe(toDotted)
  })

  it('allows parent and sibling paths outside the reference folder', () => {
    expect(referencePathIn([ref], [root], cwd)).toBeNull()
    expect(referencePathIn([ref], [path.join(root, 'ref-other', 'a.ts')], cwd)).toBeNull()
    expect(referencePathIn([ref], [path.join(ref, '..', 'outside.ts')], cwd)).toBeNull()
    expect(referencePathIn([ref], ['..'], cwd)).toBeNull()
    // Starting inside the reference folder, stepping up once stays inside while stepping up twice leaves it.
    expect(referencePathIn([ref], ['..'], path.join(ref, 'nested'))).toBe('..')
    expect(referencePathIn([ref], [path.join('..', '..')], path.join(ref, 'nested'))).toBeNull()
  })
})
