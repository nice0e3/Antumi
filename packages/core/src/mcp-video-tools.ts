import { z } from 'zod'
import type { RpcConnection } from '@antumi/protocol'

export const VIDEO_TOOL = 'workbuddy_video'

const Arguments = z.strictObject({
  model: z.string().trim().min(1).max(100).optional(),
  prompt: z.string().trim().min(1).max(2500).optional(),
  negative_prompt: z.string().trim().max(2500).optional(),
  seconds: z.number().int().min(1).max(60).optional(),
  resolution: z.string().trim().max(10).optional(),
  aspect_ratio: z.string().trim().max(10).optional(),
  sound: z.boolean().optional(),
  first_frame: z.string().max(15_000_000).optional(),
  last_frame: z.string().max(15_000_000).optional(),
  task: z.string().trim().min(3).max(300).optional()
})

type McpResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean }
const text = (value: string, isError = false): McpResult => ({ content: [{ type: 'text', text: value }], isError })

// Filming with the WorkBuddy account the conversation runs as. A video takes minutes and costs tens of credits, so this never waits for one:
// it starts it and gives a task, and the agent asks about the task later; once done, the video is in the conversation's folder and the
// path is given. Core does the work with that account's sign-in. There only for a conversation of the WorkBuddy agent that may act.
export function videoToolsOverCore(withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>, conversationId: string) {
  const run = async (raw: Record<string, unknown>): Promise<McpResult> => {
    const parsed = Arguments.safeParse(raw)
    if (!parsed.success) return text(`参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
    const a = parsed.data
    const starting = Boolean(a.model || a.prompt)
    if (a.task && starting) return text('一次只能做一件事：要么用 model 和 prompt 开始拍，要么用 task 问进度。', true)
    if (starting && (!a.model || !a.prompt)) return text('要拍视频，model 和 prompt 都要给；只想看有哪些模型，什么都不给。', true)
    try {
      return await withCore(async (rpc): Promise<McpResult> => {
        if (!rpc.features.includes('workbuddy-video')) return text('这个版本的 Antumi 不支持用 WorkBuddy 拍视频。', true)
        if (a.task) {
          const followed = await rpc.call('workbuddy.followVideo', { conversationId, task: a.task })
          switch (followed.state) {
            case 'waiting': return text('还在排队，还没开始拍。过一会儿（半分钟以上）再用同一个 task 来问，不要连着问。')
            case 'running': return text('还在拍。过一会儿（半分钟以上）再用同一个 task 来问，不要连着问。')
            case 'failed': return text(`视频没有拍成：${followed.error}`, true)
            case 'done': return text(`拍好了，视频在 ${followed.path}。${followed.credits === null ? '' : `花了这个 WorkBuddy 账号 ${followed.credits} 积分。`}告诉用户这个路径，用系统播放器打开。`)
          }
        }
        if (!starting) {
          const { models } = await rpc.call('workbuddy.videoModels', { conversationId })
          if (models.length === 0) return text('这个 WorkBuddy 账号现在没有可用的视频模型。')
          return text(`这个账号可以拍视频的模型：\n${models.map((each) => `- ${each.id}（${each.name}）：${each.seconds.join('、')} 秒；分辨率 ${each.resolutions.join('、')}；画面比例 ${each.ratios.join('、')}；${each.fromImage ? '可以从图片开始' : '只能用文字'}；声音${each.audio === 'always-on' ? '一定有' : each.audio === 'switchable' ? '可开关' : '无'}；提示词最长 ${each.maxPrompt} 字`).join('\n')}\n每条视频会花这个账号几十到一百积分，所以只在用户要视频时才拍。用 model 和 prompt 开始，会得到一个 task，再用 task 问进度。`)
        }
        const started = await rpc.call('workbuddy.startVideo', {
          conversationId, model: a.model!, prompt: a.prompt!,
          ...(a.negative_prompt ? { negativePrompt: a.negative_prompt } : {}), ...(a.seconds ? { seconds: a.seconds } : {}), ...(a.resolution ? { resolution: a.resolution } : {}),
          ...(a.aspect_ratio ? { aspectRatio: a.aspect_ratio } : {}), ...(a.sound === undefined ? {} : { sound: a.sound }),
          ...(a.first_frame ? { firstFrame: a.first_frame } : {}), ...(a.last_frame ? { lastFrame: a.last_frame } : {})
        })
        return text(`已经开始拍（${started.model}），这会花这个账号的积分。task 是：${started.task}\n要几分钟。过一会儿（半分钟以上）用这个 task 来问进度，不要原地等，也不要连着问。`)
      })
    } catch (error) {
      return text(`没能拍视频：${error instanceof Error ? error.message : String(error)}`, true)
    }
  }
  return [{
    spec: {
      name: VIDEO_TOOL,
      title: '用 WorkBuddy 拍视频',
      description:
        '用当前对话所在的 WorkBuddy 账号拍视频。不带参数先列出这个账号能用的视频模型和每个模型能接受的长度、分辨率、比例；' +
        '用 model 和 prompt 开始拍，会得到一个 task（不会等视频拍完）；拍视频要几分钟，之后用 task 来问进度，拍好后视频会存进对话的文件夹并给出路径。' +
        '每条视频要花这个账号几十到一百积分，所以只在用户要视频时才拍，不要为了试一试拍。',
      inputSchema: {
        type: 'object',
        properties: {
          model: { type: 'string', description: '视频模型的 id，从不带参数时的列表里选' },
          prompt: { type: 'string', description: '要拍的内容，长度上限看模型' },
          negative_prompt: { type: 'string', description: '不想出现的内容' },
          seconds: { type: 'number', description: '时长（秒），只能是模型列出的几种' },
          resolution: { type: 'string', description: '分辨率，如 720P、1080P，只能是模型列出的' },
          aspect_ratio: { type: 'string', description: '画面比例，如 16:9；给了首帧图片就不要给' },
          sound: { type: 'boolean', description: '要不要声音；有的模型一定有声音' },
          first_frame: { type: 'string', description: '首帧图片，data:image/png;base64,… 形式；要模型支持从图片开始' },
          last_frame: { type: 'string', description: '尾帧图片，data URL 形式；要模型支持' },
          task: { type: 'string', description: '开始拍时得到的 task，用来问进度；和 model、prompt 不要同时给' }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    run
  }]
}
