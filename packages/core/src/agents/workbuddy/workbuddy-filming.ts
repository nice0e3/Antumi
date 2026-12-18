import { existsSync, statSync } from 'node:fs'
import { chmod, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { AgentKind } from '@antumi/protocol'
import { Rejection } from '../../rejection'
import type { CreditsAuth } from './workbuddy-credits'
import type { VideoModel, VideoRequest, VideoState } from './workbuddy-video'

// What a WorkBuddy conversation films with: its own account's sign-in, never another's, and only in a conversation of the WorkBuddy
// agent. A video is started, then followed; once done, it is downloaded into the conversation's own folder (where an agent's output
// for the user goes) and its path given, since Antumi's chat shows pictures and pages but plays no video.
export type FilmingDeps = {
  conversations: { get(id: string): { agent: AgentKind }; accountOf(id: string, agent: AgentKind): string; outputDirectory(id: string): Promise<string> }
  accounts: { drawAuth(agent: AgentKind, id: string): Promise<CreditsAuth | null> }
  models(auth: CreditsAuth): Promise<VideoModel[]>
  startVideo(auth: CreditsAuth, request: VideoRequest): Promise<{ task: string; model: string }>
  videoStatus(auth: CreditsAuth, task: string): Promise<VideoState>
  // Writes the video at the address into a new file.
  download(url: string, file: string): Promise<void>
}

export type Followed = Exclude<VideoState, { state: 'done' }> | { state: 'done'; path: string; credits: number | null }

// The part of a task that names the video: letters, digits and dashes only, so it can be part of a file name and never a path.
const TASK_PART = /^[A-Za-z0-9_-]{1,120}$/

export function workbuddyFilming(deps: FilmingDeps) {
  const authFor = async (conversationId: string): Promise<CreditsAuth> => {
    if (deps.conversations.get(conversationId).agent !== 'workbuddy') throw new Rejection('workbuddy-images-unsupported', '只有用 WorkBuddy 的对话才能用 WorkBuddy 拍视频')
    const auth = await deps.accounts.drawAuth('workbuddy', deps.conversations.accountOf(conversationId, 'workbuddy'))
    if (!auth) throw new Rejection('workbuddy-images-signin', '这个对话的 WorkBuddy 账号没有在浏览器里登录，不能拍视频')
    return auth
  }
  return {
    async models(conversationId: string): Promise<{ models: VideoModel[] }> {
      return { models: await deps.models(await authFor(conversationId)) }
    },
    async start({ conversationId, ...request }: VideoRequest & { conversationId: string }): Promise<{ task: string; model: string }> {
      return deps.startVideo(await authFor(conversationId), request)
    },
    async follow({ conversationId, task }: { conversationId: string; task: string }): Promise<Followed> {
      const auth = await authFor(conversationId)
      const at = task.indexOf(' ')
      const id = at > 0 ? task.slice(at + 1) : ''
      if (!TASK_PART.test(id) || !TASK_PART.test(task.slice(0, Math.max(at, 0)))) throw new Error('这不是用 WorkBuddy 开始的视频任务')
      const directory = await deps.conversations.outputDirectory(conversationId)
      const file = path.join(directory, `workbuddy-video-${id}.mp4`)
      // A video already downloaded is not downloaded again, and costs nothing to ask about.
      if (existsSync(file) && statSync(file).isFile()) return { state: 'done', path: file, credits: null }
      const state = await deps.videoStatus(auth, task)
      if (state.state !== 'done') return state
      const partial = `${file}.${randomBytes(4).toString('hex')}.part`
      try {
        await deps.download(state.url, partial)
        await chmod(partial, 0o600)
        await rename(partial, file)
      } finally {
        await rm(partial, { force: true })
      }
      return { state: 'done', path: file, credits: state.credits }
    }
  }
}
