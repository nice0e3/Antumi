import { vibrator } from '@kit.SensorServiceKit';
import { BusinessError } from '@kit.BasicServicesKit';

// A light touch under the finger, as the Android app gives: a soft one for a choice, a firmer one
// for an action that does something. Silent where the phone has no such effect or the user turned
// touch feedback off.

function play(effect: string): void {
  try {
    if (!vibrator.isSupportEffectSync(effect)) return;
    vibrator.startVibration({ type: 'preset', effectId: effect, count: 1 }, { usage: 'touch' })
      .catch((error: BusinessError) => console.info(`[antumi] haptic skipped: ${error.message}`));
  } catch {
    // No vibrator, or no permission: nothing to feel.
  }
}

export function tap(): void {
  play('haptic.effect.soft');
}

export function confirmTap(): void {
  play('haptic.effect.hard');
}
