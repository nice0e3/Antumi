import { bundleManager, common, ConfigurationConstant } from '@kit.AbilityKit';
import { CoreEndpoint, coreEndpoint } from '../host/HostClient';
import { BrowserOverlay, BrowserRect } from '../browser/BrowserHost';
import { userHome } from './Home';
import { pickFolder as chooseFolder } from './Folders';
import { removeAutostart, removeLauncher } from '../host/AutostartFile';

// Exposed to the renderer as `native`. Every method returns a promise; they reach the page when
// the object is registered with the Web component's javaScriptProxy attribute
// (registerJavaScriptProxy in onControllerAttached hands back only the call handle).

export class ShellBridge {
  private context: common.UIAbilityContext;
  private overlay: BrowserOverlay;

  constructor(context: common.UIAbilityContext, overlay: BrowserOverlay) {
    this.context = context;
    this.overlay = overlay;
  }

  async getCoreEndpoint(): Promise<CoreEndpoint | null> {
    return coreEndpoint(userHome());
  }

  // Undo the autostart install: the ~/.zshrc block goes first (through its own atomic write),
  // then the exported launcher, so a login shell that opens mid-way starts nothing.
  async disableAutostart(): Promise<boolean> {
    const home = userHome();
    const removed = removeAutostart(home);
    removeLauncher(home);
    return removed;
  }

  async appVersion(): Promise<string> {
    try {
      return bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
    } catch (error) {
      console.error(`[antumi] read app version failed: ${JSON.stringify(error)}`);
      return '0.0.0-m0';
    }
  }

  // The system folder picker has no title of its own (DocumentSelectOptions has no title field),
  // so the dialog title the renderer sends is accepted for signature parity and cannot be shown.
  async pickFolder(defaultPath?: string, _title?: string): Promise<string | null> {
    return chooseFolder(this.context, defaultPath);
  }

  // The page themes itself via data-theme; this follows it in the shell around it — the waiting
  // page's resources and the window chrome — the same place the desktop main drives nativeTheme.
  async setTheme(theme: string): Promise<void> {
    if (theme !== 'system' && theme !== 'light' && theme !== 'dark') return;
    const mode = theme === 'dark'
      ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK
      : theme === 'light'
        ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT
        : ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
    try {
      this.context.getApplicationContext().setColorMode(mode);
    } catch (error) {
      console.error(`[antumi] set color mode ${theme} failed: ${JSON.stringify(error)}`);
    }
  }

  // Applies the app language so resource-loaded shell text follows the page's locale; the waiting
  // page's strings are not resources yet, so until they are this only reaches what is.
  async setLanguage(locale: string): Promise<void> {
    if (locale !== 'zh' && locale !== 'en') return;
    try {
      this.context.getApplicationContext().setLanguage(locale);
    } catch (error) {
      console.error(`[antumi] set language ${locale} failed: ${JSON.stringify(error)}`);
    }
  }

  // The renderer reports what the panel did, and the host is what draws it. An id that names no tab is
  // the renderer putting the panel away. The proxy carries only strings across the boundary, so the id
  // arrives as text and the rect as JSON text.
  async browserShow(tabId: string): Promise<boolean> {
    this.overlay.show(tabId === '' ? null : tabId);
    return true;
  }

  async browserBounds(raw: string): Promise<void> {
    let parsed: Record<string, number>;
    try {
      parsed = JSON.parse(raw) as Record<string, number>;
    } catch (error) {
      // A report that is not JSON names no panel at all, and the last good one stands.
      return;
    }
    const x = Number(parsed.x);
    const y = Number(parsed.y);
    const width = Number(parsed.width);
    const height = Number(parsed.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return;
    this.overlay.bounds({ x, y, width, height });
  }

  async browserOccluded(occluded: boolean): Promise<boolean> {
    this.overlay.occluded(occluded);
    return true;
  }
}
