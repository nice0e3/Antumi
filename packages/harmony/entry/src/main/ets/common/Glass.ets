import { uiMaterial } from '@kit.ArkUI';

// Frosted glass for what floats over the content, as the system's own panels look.
// - Title bars take the system's own material (HarmonyOS 沉浸光感, uiMaterial.ImmersiveMaterial),
//   which the app turns on in its module (metadata ohos.arkui.UIMaterial.state). The system applies
//   it only there and in tab bars: set on any other component it logs "Material inactive: out of
//   scope" and draws nothing.
// - Panes over the content (the input box, a request card, the @ and / list) take the system's
//   frosted blur instead (backgroundBlurStyle), which works anywhere: the messages scrolling under
//   them show through frosted.
// On a phone without the material, title bars keep their plain colour; panes are frosted either way.

let checked = false;
let supported = false;

export function glassOn(): boolean {
  if (!checked) {
    checked = true;
    try {
      supported = uiMaterial.isImmersiveMaterialSupported();
      // Once a run, to tell from the log which look the phone gets.
      console.info(`[antumi] immersive material: ${supported}, level ${uiMaterial.getGlobalMaterialLevel()}, app state ${uiMaterial.getMaterialInfo().state}`);
    } catch (error) {
      console.info(`[antumi] system material unread: ${JSON.stringify(error)}`);
      supported = false;
    }
  }
  return supported;
}

// A title bar: the system's glass, lightly tinted, the content showing through.
export function barGlass(): uiMaterial.Material | undefined {
  return glassOn() ? new uiMaterial.ImmersiveMaterial({ style: uiMaterial.ImmersiveStyle.REGULAR }) : undefined;
}
