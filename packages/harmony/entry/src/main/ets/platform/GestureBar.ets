import { window } from '@kit.ArkUI';

// How tall the system's gesture bar is, in vp, kept in AppStorage for the home page's tab bar,
// which is laid out under the gesture bar and keeps its tabs above it.
export const GESTURE_BAR_KEY = 'antumi.gestureBar';

export function followGestureBar(main: window.Window): void {
  try {
    const ui = main.getUIContext();
    const read = (area: window.AvoidArea): void => {
      AppStorage.setOrCreate<number>(GESTURE_BAR_KEY, ui.px2vp(area.bottomRect.height));
    };
    read(main.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR));
    main.on('avoidAreaChange', (change: window.AvoidAreaOptions) => {
      if (change.type === window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR) read(change.area);
    });
  } catch (error) {
    console.info(`[antumi] gesture bar not followed: ${JSON.stringify(error)}`);
  }
}
