import { z } from 'zod'
import { readFile } from 'node:fs/promises'
import type { RpcConnection } from '@antumi/protocol'
import type { AttachmentStore } from './attachment-store'

export const IMAGE_TOOL = 'workbuddy_image'

const Arguments = z.strictObject({
  model: z.string().trim().min(1).max(100).optional(),
  prompt: z.string().trim().min(1).max(4000).optional(),
  size: z.string().trim().max(20).optional(),
  count: z.number().int().min(1).max(4).optional(),
  quality: z.string().trim().max(20).optional()
})

type McpResult = { content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>; isError: boolean }
const text = (value: string, isError = false): McpResult => ({ content: [{ type: 'text', text: value }], isError })
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }

// Drawing with the WorkBuddy account the conversation runs as: its image models, and a picture made with one. Core makes the call, with
// that account's sign-in, so each picture costs that account's credits; this tool only asks, and shows what comes back. There only
// for a conversation of the WorkBuddy agent. `read` gives a stored picture's bytes as base64 (the attachment's file), for the image block.
export function imageToolsOverCore(
  withCore: <T>(work: (rpc: RpcConnection) => Promise<T>) => Promise<T>,
  conversationId: string,
  attachments: Pick<AttachmentStore, 'pathOf'>,
  read?: (id: string) => Promise<string | null>
) {
  const reader = read ?? (async (id: string) => {
    const file = await attachments.pathOf(id)
    return file ? (await readFile(file)).toString('base64') : null
  })
  const run = async (raw: Record<string, unknown>): Promise<McpResult> => {
    const parsed = Arguments.safeParse(raw)
    if (!parsed.success) return text(`参数不对：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, true)
    const { model, prompt, size, count, quality } = parsed.data
    try {
      return await withCore(async (rpc): Promise<McpResult> => {
        if (!rpc.features.includes('workbuddy-images')) return text('这个版本的 Antumi 不支持用 WorkBuddy 画图。', true)
        if (!model && !prompt) {
          const { models } = await rpc.call('workbuddy.imageModels', { conversationId })
          if (models.length === 0) return text('这个 WorkBuddy 账号现在没有可用的图片模型。')
          return text(`这个账号可以画图的模型：\n${models.map((each) => `- ${each.id}（${each.name}${each.edits ? '，也能改图' : ''}）`).join('\n')}\n每张图都会花这个账号的积分。用 model 和 prompt 来画。`)
        }
        if (!model || !prompt) return text('要画图，model 和 prompt 都要给；只想看有哪些模型，两个都不给。', true)
        const drawn = await rpc.call('workbuddy.drawImage', { conversationId, model, prompt, ...(size ? { size } : {}), ...(count ? { count } : {}), ...(quality ? { quality } : {}) })
        const blocks: McpResult['content'] = []
        for (const image of drawn.images) {
          const data = await reader(image.id)
          if (data) blocks.push({ type: 'image', data, mimeType: MIME[image.id.split('.').pop() ?? ''] ?? 'image/png' })
        }
        blocks.push({ type: 'text', text: `画好了 ${drawn.images.length} 张（${drawn.model}），用户在对话里能看到。这花了这个 WorkBuddy 账号的积分。` })
        return { content: blocks, isError: false }
      })
    } catch (error) {
      return text(`没能画图：${error instanceof Error ? error.message : String(error)}`, true)
    }
  }
  return [{
    spec: {
      name: IMAGE_TOOL,
      title: '用 WorkBuddy 画图',
      description:
        '用当前对话所在的 WorkBuddy 账号画图。不带参数先列出这个账号能用的图片模型；再用 model 和 prompt 画。' +
        '每张图都要花这个账号的积分，所以只在用户要图时才画，不要为了试一试画。',
      inputSchema: {
        type: 'object',
        properties: {
          model: { type: 'string', description: '图片模型的 id，从不带参数时的列表里选' },
          prompt: { type: 'string', description: '要画的内容，最长 4000 字' },
          size: { type: 'string', description: '尺寸，如 1024x1024；不给就用模型默认' },
          count: { type: 'number', description: '张数，1 到 4，默认 1' },
          quality: { type: 'string', description: '仅 GPT Image 用的质量，如 high' }
        },
        additionalProperties: false
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    run
  }]
}
