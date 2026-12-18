import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCommunityPreview } from './pet-library'

const hooks = vi.hoisted(() => {
  const cleanup: Array<() => void> = []
  return { cleanup, setState: vi.fn(), core: { rpc: { features: ['pets-ecosystem'], call: vi.fn() } } }
})

vi.mock('react', async (load) => ({
  ...await load<typeof import('react')>(),
  useState: (initial: unknown) => [initial, hooks.setState],
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect()
    if (cleanup) hooks.cleanup.push(cleanup)
  }
}))
vi.mock('./core-store', () => ({
  useCore: (selector: (state: typeof hooks.core) => unknown) => selector(hooks.core)
}))

const slug = '002'
const spritesheetUrl = 'https://assets.petdex.dev/pets/002/sprite.webp'
const params = { slug, spritesheetUrl, spriteVersion: 2 }

function mountPreview(thumbnail: boolean) {
  return useCommunityPreview(slug, spritesheetUrl, 2, true, false, thumbnail)
}

beforeEach(() => {
  hooks.setState.mockClear()
  hooks.core.rpc = {
    features: ['pets-ecosystem'],
    call: vi.fn((_method, request: { thumbnail?: boolean }) => Promise.resolve({
      slug, mimeType: 'image/webp', data: 'YQ==', frameWidth: 192, frameHeight: 208, spriteVersion: 2,
      columns: request.thumbnail ? 6 : 8, rows: request.thumbnail ? 1 : 11
    }))
  }
})

afterEach(() => {
  for (const cleanup of hooks.cleanup.splice(0)) cleanup()
})

describe('community preview RPCs and cache', () => {
  it('requests and reuses a full sheet on cores without thumbnail support', async () => {
    mountPreview(true)
    expect(hooks.core.rpc.call).toHaveBeenCalledExactlyOnceWith('pets.communityPreview', params)
    await vi.waitFor(() => expect(hooks.setState).toHaveBeenLastCalledWith(expect.objectContaining({
      asset: expect.objectContaining({ grid: expect.objectContaining({ rows: 11 }) })
    })))
    mountPreview(false)
    expect(hooks.core.rpc.call).toHaveBeenCalledTimes(1)
  })

  it('caches a supported thumbnail and a full sheet independently for the same pet', async () => {
    hooks.core.rpc.features.push('pets-community-thumbnails')
    mountPreview(true)
    await vi.waitFor(() => expect(hooks.setState).toHaveBeenLastCalledWith(expect.objectContaining({
      asset: expect.objectContaining({ grid: expect.objectContaining({ rows: 1, columns: 6 }) })
    })))

    mountPreview(false)
    await vi.waitFor(() => expect(hooks.setState).toHaveBeenLastCalledWith(expect.objectContaining({
      asset: expect.objectContaining({ grid: expect.objectContaining({ rows: 11, columns: 8 }) })
    })))
    expect(hooks.core.rpc.call.mock.calls).toEqual([
      ['pets.communityPreview', { ...params, thumbnail: true }],
      ['pets.communityPreview', params]
    ])

    mountPreview(true)
    expect(hooks.setState).toHaveBeenLastCalledWith(expect.objectContaining({
      loading: false, asset: expect.objectContaining({ grid: expect.objectContaining({ rows: 1 }) })
    }))
    mountPreview(false)
    expect(hooks.setState).toHaveBeenLastCalledWith(expect.objectContaining({
      loading: false, asset: expect.objectContaining({ grid: expect.objectContaining({ rows: 11 }) })
    }))
    expect(hooks.core.rpc.call).toHaveBeenCalledTimes(2)
  })
})
