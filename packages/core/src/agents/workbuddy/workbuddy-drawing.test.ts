import { describe, expect, it, vi } from 'vitest'
import { workbuddyDrawing } from './workbuddy-drawing'

const PNG = new Uint8Array([1, 2, 3])
const auth = { origin: 'https://copilot.tencent.com', token: 'tok', userId: 'u' }

function make(over: { agent?: string; account?: string; auth?: typeof auth | null; drawn?: () => Promise<{ images: Uint8Array[]; model: string }> } = {}) {
  const put = vi.fn(async (_bytes: Uint8Array) => ({ id: 'abc.png', width: 640, height: 480 }))
  const drawAuth = vi.fn(async (_agent: string, _id: string) => ('auth' in over ? over.auth ?? null : auth))
  const draw = vi.fn(over.drawn ?? (async () => ({ images: [PNG, PNG], model: 'hunyuan-image-alpha' })))
  const models = vi.fn(async () => [{ id: 'hunyuan-image-alpha', name: 'H', edits: false }])
  const drawing = workbuddyDrawing({
    conversations: { get: () => ({ agent: (over.agent ?? 'workbuddy') as never }), accountOf: () => over.account ?? 'acct-2' },
    accounts: { drawAuth },
    store: { put },
    imageModels: models,
    drawImage: draw
  })
  return { drawing, put, drawAuth, draw, models }
}

describe('drawing in a WorkBuddy conversation', () => {
  it('draws with the conversation’s own account, and keeps each picture as an attachment', async () => {
    const { drawing, put, drawAuth, draw } = make()
    const result = await drawing.draw({ conversationId: 'c1', model: 'hunyuan-image-alpha', prompt: 'a cat', size: '1024x1024' })
    expect(drawAuth).toHaveBeenCalledWith('workbuddy', 'acct-2')
    expect(draw).toHaveBeenCalledWith(auth, { model: 'hunyuan-image-alpha', prompt: 'a cat', size: '1024x1024' })
    expect(put).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ images: [{ id: 'abc.png', width: 640, height: 480 }, { id: 'abc.png', width: 640, height: 480 }], model: 'hunyuan-image-alpha' })
  })

  it('lists the models of that account, and refuses a conversation of another agent before anything is asked', async () => {
    const mine = make()
    expect(await mine.drawing.models('c1')).toEqual({ models: [{ id: 'hunyuan-image-alpha', name: 'H', edits: false }] })
    const other = make({ agent: 'claude' })
    await expect(other.drawing.models('c1')).rejects.toMatchObject({ reason: 'workbuddy-images-unsupported' })
    await expect(other.drawing.draw({ conversationId: 'c1', model: 'm', prompt: 'x' })).rejects.toMatchObject({ reason: 'workbuddy-images-unsupported' })
    expect(other.drawAuth).not.toHaveBeenCalled()
    expect(other.draw).not.toHaveBeenCalled()
  })

  it('says the account is not signed in in the browser, and draws nothing, when it holds no such sign-in', async () => {
    const { drawing, draw, put } = make({ auth: null })
    await expect(drawing.draw({ conversationId: 'c1', model: 'm', prompt: 'x' })).rejects.toMatchObject({ reason: 'workbuddy-images-signin' })
    expect(draw).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('keeps nothing when the drawing fails, and passes the reason on', async () => {
    const { drawing, put } = make({ drawn: async () => { throw new Error('WorkBuddy：credits exhausted（200，错误码 40301）') } })
    await expect(drawing.draw({ conversationId: 'c1', model: 'm', prompt: 'x' })).rejects.toThrow(/credits exhausted/)
    expect(put).not.toHaveBeenCalled()
  })
})
