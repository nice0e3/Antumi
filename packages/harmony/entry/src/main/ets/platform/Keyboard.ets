import { window } from '@kit.ArkUI';

// How much of the window the soft keyboard covers, and how tall the window is, in vp, kept in
// AppStorage for the chat's request card (model/dock-fold.ts). The page itself shrinks above the
// keyboard (KeyboardAvoidMode.RESIZE), so its own size cannot say how much the keyboard took.
export const KEYBOARD_KEY = 'antumi.keyboard';
export const WINDOW_KEY = 'antumi.windowHeight';

export function followKeyboard(main: window.Window): void {
  try {
    const ui = main.getUIContext();
    AppStorage.setOrCreate<number>(WINDOW_KEY, ui.px2vp(main.getWindowProperties().windowRect.height));
    main.on('windowSizeChange', (size: window.Size) => {
      AppStorage.setOrCreate<number>(WINDOW_KEY, ui.px2vp(size.height));
    });
    // 0 once it goes, and for one floating over the page.
    main.on('keyboardHeightChange', (height: number) => {
      AppStorage.setOrCreate<number>(KEYBOARD_KEY, ui.px2vp(height));
    });
  } catch (error) {
    console.info(`[antumi] keyboard not followed: ${JSON.stringify(error)}`);
  }
}

// The window's height for the fold rule; before it is known, as if there were room.
export function windowRoom(height: number): number {
  return height > 0 ? height : 10000;
}
