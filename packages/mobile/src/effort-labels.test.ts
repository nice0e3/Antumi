import { describe, expect, it } from 'vitest'
import { strings } from './i18n'
import { effortDetail, effortName } from './labels'

describe('effort labels', () => {
  it('names the persistent level and says what it does, nothing under the others', () => {
    expect(effortName('persistent')).toBe(strings.efforts.persistent)
    expect(effortDetail('persistent')).toBe(strings.persistentHint)
    expect(effortDetail('high')).toBeUndefined()
  })

  it('shows a level it has no name for as the agent says it', () => {
    expect(effortName('turbo')).toBe('turbo')
  })
})
