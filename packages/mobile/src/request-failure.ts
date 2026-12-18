import { RpcError } from '@antumi/protocol'
import { ZodError } from 'zod'
import { t } from './i18n'

export function requestFailure(error: unknown): string {
  if (error instanceof ZodError) return t('incompatibleResponse')
  if (error instanceof RpcError) {
    switch (error.reason) {
      case 'mobile-folder-not-shared': return t('folderNotShared')
      case 'mobile-folder-unavailable': return t('folderUnavailable')
      case 'conversation-not-found': return t('noticeConversationGone')
      case 'chat-request-gone': return t('requestGone')
      case 'previous-running':
      case 'schedule-busy': return t('routineAlreadyRunning')
      case 'previous-awaiting': return t('routineStillAwaiting')
      case 'chat-busy': return t('chatBusy')
      case 'provider-route-busy': return t('providerRouteBusy')
      case 'profile-archived': return t('agentArchived')
      case 'routine-not-found': return t('routineUnavailable')
      case 'task-conversation':
      case 'task-chat-needs-resume':
      case 'no-chat': return t('taskChatOpenFromTask')
    }
  }
  return t('error', { message: error instanceof Error ? error.message : String(error) })
}
