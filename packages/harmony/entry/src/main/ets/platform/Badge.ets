import { notificationManager } from '@kit.NotificationKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { Session } from '../session/session';
import { waitingCount } from '../model/listed-conversations';

// The number on the app's icon: how many conversations wait on the user, as the list's first
// section. While the app is open it follows the list; once it is closed, each push from the
// computer sets it (core's mobile-service). Only what the app has seen live counts: a list from
// the offline cache may be old, so the number the last push left stays until the link is up.

let shown = -1;

function show(count: number): void {
  if (count === shown) return;
  shown = count;
  notificationManager.setBadgeNumber(count).catch((error: BusinessError) => {
    // A launcher without badges, or badges off for the app: nothing to show.
    shown = -1;
    console.info(`[antumi] badge not set: ${error.code}`);
  });
}

export function followBadge(session: Session): void {
  const follow = (): void => {
    if (session.status !== 'online' && session.computers.length > 0) return;
    show(session.computers.length === 0 ? 0 : waitingCount(session.conversations.values(), session.tasks));
  };
  session.subscribe(follow);
  follow();
}
