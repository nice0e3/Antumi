import { accessibility } from '@kit.AccessibilityKit';
import { curves } from '@kit.ArkUI';

// How things move, as DESIGN.md has it: a short spring when something appears or answers a touch,
// a slow loop only for what is in progress or waits on the user, and nothing that moves when the
// user asked the system to reduce animations (Settings → Accessibility): the state is still read
// from colour and words. MOTION_KEY holds whether motion is on, for pages to read through
// @StorageProp.
export const MOTION_KEY = 'antumi.motion';

function setMotion(reduced: boolean): void {
  if (AppStorage.get<boolean>(MOTION_KEY) !== !reduced) AppStorage.setOrCreate<boolean>(MOTION_KEY, !reduced);
}

let following = false;

// Read at start and followed from then on; a phone without the setting moves.
export function followMotion(): void {
  try {
    setMotion(accessibility.isAnimationReduceEnabledSync());
    if (following) return;
    accessibility.onAnimationReduceStateChange((reduced: boolean) => setMotion(reduced));
    following = true;
  } catch (error) {
    console.info(`[antumi] animation setting unread: ${JSON.stringify(error)}`);
    setMotion(false);
  }
}

export function motionOn(): boolean {
  return AppStorage.get<boolean>(MOTION_KEY) ?? true;
}

// The system's own feel for a list row or a card coming in.
const ARRIVE = curves.springMotion(0.38, 0.86);

// A row or card coming in: a little rise and fade on a spring; nothing when motion is off.
export function arrival(): TransitionEffect {
  if (!motionOn()) return TransitionEffect.IDENTITY;
  return TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 10 }))
    .animation({ curve: ARRIVE });
}

// A dock or bar sliding up from the input; nothing when motion is off.
export function dockIn(): TransitionEffect {
  if (!motionOn()) return TransitionEffect.IDENTITY;
  return TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 16 })).combine(TransitionEffect.scale({ x: 0.98, y: 0.98 }))
    .animation({ curve: ARRIVE });
}
