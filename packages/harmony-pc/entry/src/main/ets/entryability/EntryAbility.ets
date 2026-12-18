import { UIAbility } from '@kit.AbilityKit';
import { window, display } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';

const WINDOW_WIDTH = 1920;
const WINDOW_HEIGHT = 1200;

// The shell: load the single page, then fix the main window at 1920x1200, centered on the screen
// (the system places a new window near the top-left). Neither is allowed to hold up startup, so
// failures are only logged.
export default class EntryAbility extends UIAbility {
  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err: BusinessError) => {
      if (err.code) {
        console.error(`[antumi] loadContent failed: ${JSON.stringify(err)}`);
        return;
      }
      try {
        const win = windowStage.getMainWindowSync();
        win.resize(WINDOW_WIDTH, WINDOW_HEIGHT).then(() => {
          const screen = display.getDefaultDisplaySync();
          const x = Math.floor((screen.width - WINDOW_WIDTH) / 2);
          const y = Math.floor((screen.height - WINDOW_HEIGHT) / 2);
          if (x < 0 || y < 0) return; // smaller screen: leave the window where the system put it
          win.moveWindowTo(x, y).catch((error: BusinessError) => {
            console.error(`[antumi] moveWindowTo failed: ${JSON.stringify(error)}`);
          });
        }).catch((error: BusinessError) => {
          console.error(`[antumi] resize failed: ${JSON.stringify(error)}`);
        });
      } catch (error) {
        console.error(`[antumi] resize skipped: ${JSON.stringify(error)}`);
      }
    });
  }
}
