import { describe, expect, it } from 'vitest'
import { withinDeadline } from './action-deadline'

describe('withinDeadline', () => {
  it('passes the action through when it finishes in time', async () => {
    await expect(withinDeadline(Promise.resolve('done'), 50)).resolves.toBe('done')
    await expect(withinDeadline(Promise.reject(new Error('failed')), 50)).rejects.toThrow('failed')
  })

  it('refuses an action that never finishes', async () => {
    await expect(withinDeadline(new Promise(() => {}), 10)).rejects.toMatchObject({ reason: 'browser-action-timeout' })
  })
})
