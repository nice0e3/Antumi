import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { appSession } from '../platform/HarmonyPlatform';

// The app's session for a page, made on first use from the page's own context.
export function sessionFor(context: common.UIAbilityContext): Session {
  return appSession(context);
}

// What a status reads as under the computer's name.
export function statusText(status: string): Resource {
  if (status === 'online') return $r('app.string.status_online');
  if (status === 'connecting') return $r('app.string.status_connecting');
  if (status === 'revoked') return $r('app.string.status_revoked');
  if (status === 'idle') return $r('app.string.status_idle');
  return $r('app.string.status_offline');
}
