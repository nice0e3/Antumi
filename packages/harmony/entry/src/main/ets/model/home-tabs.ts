// The home page's tabs, as the Android app's home-tabs.ts: 会话 · 任务 · 智能体 · 我的.

export const HOME_TABS: string[] = ['conversations', 'tasks', 'agents', 'me']

export function homeTabOf(tab: string): string {
  return HOME_TABS.indexOf(tab) >= 0 ? tab : 'conversations'
}

// A tab's count on its badge: the waiting conversations on 会话, the tasks to review on 任务.
export function tabCount(tab: string, waiting: number, review: number): number {
  return tab === 'conversations' ? waiting : tab === 'tasks' ? review : 0
}

// The needs-you bar floats over every tab while something waits, except where it would repeat the
// list: on 会话 it shows once the 等你 section has scrolled away above the top, or holds fewer than
// wait because a project or a search narrows it.
export function needsYouShown(tab: string, waiting: number, waitingHidden: boolean): boolean {
  if (waiting === 0) return false
  return tab !== 'conversations' || waitingHidden
}

// Back on another tab returns to 会话 first; on 会话 it leaves the app (false: not taken).
export function backGoesHome(tab: string, pushed: number, locked: boolean): boolean {
  return !locked && pushed === 0 && tab !== 'conversations'
}
