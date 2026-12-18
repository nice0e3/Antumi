import type { AgentKind, ChatImage } from '@antumi/protocol'
import { Rejection } from '../../rejection'
import type { CreditsAuth } from './workbuddy-credits'
import type { DrawRequest, ImageModel } from './workbuddy-images'

// What a WorkBuddy conversation draws with: its own account's sign-in, never another's, and only in a conversation of the WorkBuddy
// agent, so no other agent spends a WorkBuddy account's credits. The pictures are kept as attachments, as a screenshot is.
export type DrawingDeps = {
  conversations: { get(id: string): { agent: AgentKind }; accountOf(id: string, agent: AgentKind): string }
  accounts: { drawAuth(agent: AgentKind, id: string): Promise<CreditsAuth | null> }
  store: { put(bytes: Uint8Array): Promise<{ id: string; width: number; height: number }> }
  imageModels(auth: CreditsAuth): Promise<ImageModel[]>
  drawImage(auth: CreditsAuth, request: DrawRequest): Promise<{ images: Uint8Array[]; model: string }>
}

export function workbuddyDrawing(deps: DrawingDeps) {
  const authFor = async (conversationId: string): Promise<CreditsAuth> => {
    if (deps.conversations.get(conversationId).agent !== 'workbuddy') throw new Rejection('workbuddy-images-unsupported', '只有用 WorkBuddy 的对话才能用 WorkBuddy 画图')
    const auth = await deps.accounts.drawAuth('workbuddy', deps.conversations.accountOf(conversationId, 'workbuddy'))
    if (!auth) throw new Rejection('workbuddy-images-signin', '这个对话的 WorkBuddy 账号没有在浏览器里登录，不能画图')
    return auth
  }
  return {
    async models(conversationId: string): Promise<{ models: ImageModel[] }> {
      return { models: await deps.imageModels(await authFor(conversationId)) }
    },
    async draw({ conversationId, ...request }: DrawRequest & { conversationId: string }): Promise<{ images: ChatImage[]; model: string }> {
      const drawn = await deps.drawImage(await authFor(conversationId), request)
      const images: ChatImage[] = []
      for (const bytes of drawn.images) {
        const info = await deps.store.put(bytes)
        images.push({ id: info.id, width: info.width, height: info.height })
      }
      return { images, model: drawn.model }
    }
  }
}
