import { PluginError, PluginHostError, type PluginCallFields, type PluginCommandResult, type PluginEventOf } from '@antumi/plugin-sdk'
import { postJson, webhookUrl, type Post } from './notify.js'

const text = (context: PluginCallFields, zh: string, en: string): string => context.locale === 'en' ? en : zh

async function taskTitle(context: PluginCallFields, id: string): Promise<string | null> {
  try { return (await context.host.call('tasks.get', { id })).task.title } catch (error) {
    // Deleted since the event: nothing to say about it.
    if (error instanceof PluginHostError && error.code === 'not-found') return null
    throw error
  }
}

export function createHandlers(post: Post = postJson()) {
  // Without a webhook an event has nowhere to go and is dropped; a command says what is missing.
  const send = async (context: PluginCallFields, message: string): Promise<void> => {
    const hook = webhookUrl(context.secrets)
    if (hook === 'none') throw new PluginError(text(context, '请先在「设置 → 插件」里填写 webhook 地址', 'Set a webhook URL in Settings → Plugins first'))
    if (hook === 'refused') throw new PluginError(text(context, '这个 webhook 地址不被接受：必须是 https，或本机的 http', 'This webhook URL is not accepted: it must be https, or http on this machine'))
    await post(hook.url, message, context.signal)
  }

  return {
    events: {
      // Batches arrive one event at a time. A task that went on and came back is merged away by Antumi.
      async 'task.statusChanged'(event: PluginEventOf<'task.statusChanged'>, context: PluginCallFields) {
        const { taskId, after } = event.data
        if (after !== 'review' && !(after === 'done' && context.settings.alsoDone === true)) return
        if (typeof webhookUrl(context.secrets) === 'string') return
        const title = await taskTitle(context, taskId)
        if (title === null) return
        await send(context, after === 'review'
          ? text(context, `任务「${title}」等待评审`, `Task "${title}" is waiting for review`)
          : text(context, `任务「${title}」已完成`, `Task "${title}" is done`))
      }
    },
    commands: {
      async sendTest(_args: Record<string, unknown> | undefined, context: PluginCallFields): Promise<PluginCommandResult> {
        await send(context, text(context, 'Antumi 的测试消息：webhook 可用', 'Test message from Antumi: the webhook works'))
        return { notice: text(context, '测试消息已发送', 'Test message sent') }
      },
      async notifyTask(args: Record<string, unknown> | undefined, context: PluginCallFields): Promise<PluginCommandResult> {
        const target = args?.target
        const id = typeof target === 'object' && target !== null && 'kind' in target && target.kind === 'task' && 'id' in target && typeof target.id === 'string' ? target.id : null
        if (!id) return { notice: text(context, '请在任务的菜单里使用这个命令', "Use this command from a task's menu") }
        const title = await taskTitle(context, id)
        if (title === null) return { notice: text(context, '找不到这个任务', 'That task no longer exists') }
        await send(context, text(context, `提醒：任务「${title}」需要你看一下`, `Reminder: task "${title}" needs a look`))
        return { notice: text(context, '已通知', 'Notified') }
      }
    }
  }
}
