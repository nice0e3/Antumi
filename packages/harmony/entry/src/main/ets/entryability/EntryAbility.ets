import { AbilityConstant, Configuration, UIAbility, Want } from '@kit.AbilityKit';
import { KeyboardAvoidMode, window } from '@kit.ArkUI';
import { BusinessError } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import { appSession, existingSession } from '../platform/HarmonyPlatform';
import { Session } from '../session/session';
import { systemModeChanged, useTheme } from '../common/Theme';
import { followMotion } from '../common/Motion';
import { followKeyboard } from '../platform/Keyboard';
import { followGestureBar } from '../platform/GestureBar';

// A tapped push hands the app its chat link (antumi://chat?…) in the want's parameters.
function openFrom(want: Want, session: Session): void {
  const parameters = want.parameters;
  const link = parameters !== undefined ? parameters['open'] : undefined;
  if (typeof link === 'string') session.openLink(link);
}

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    const session = appSession(this.context);
    useTheme(this.context, {
      palette: session.palette, themeMode: session.themeMode, markdownTheme: session.markdownTheme, markdownPacks: session.markdownPacks,
      backdrop: session.backdrop, backdropImage: session.backdropImage
    });
    followMotion();
    openFrom(want, session);
  }

  onConfigurationUpdate(config: Configuration): void {
    systemModeChanged(config.colorMode);
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    const session = existingSession();
    if (session !== null) openFrom(want, session);
  }

  onForeground(): void {
    const session = existingSession();
    if (session !== null) session.setActive(true);
  }

  onBackground(): void {
    const session = existingSession();
    if (session !== null) session.setActive(false);
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (err: BusinessError) => {
      if (err.code) {
        console.error(`[antumi] loadContent failed: ${JSON.stringify(err)}`);
        return;
      }
      // Pushes from the computer show only once the user allows notifications; the system asks once.
      notificationManager.requestEnableNotification(this.context).catch((error: BusinessError) => {
        console.info(`[antumi] notifications not enabled: ${error.code}`);
      });
      // The input stays above the keyboard: the page shrinks rather than slides.
      try {
        windowStage.getMainWindowSync().getUIContext().setKeyboardAvoidMode(KeyboardAvoidMode.RESIZE);
      } catch (error) {
        console.info(`[antumi] keyboard mode skipped: ${JSON.stringify(error)}`);
      }
      followKeyboard(windowStage.getMainWindowSync());
      followGestureBar(windowStage.getMainWindowSync());
    });
  }
}
