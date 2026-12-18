import { common, Want } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import { webview } from '@kit.ArkWeb';
import { fullDiskGranted } from '../setup/FullDisk';
import { SetupPage } from '../setup/SetupPage';
import { AutostartPage } from '../setup/AutostartPage';
import { autostartInstalled, focusSelf, installAutostart, openLoginShell } from '../host/AutostartFile';
import { HdcdClient } from '../host/HdcdClient';
import { ensure, runtimeVersion } from '../host/RuntimeBundle';
import { LAUNCHER_NAME } from '../host/Paths';
import { HostFile, reachable, readHostFile, waitForHost } from '../host/HostClient';
import { startExpired } from '../host/StartWatch';
import { PreviewScheme, registerPreviewScheme } from '../host/PreviewScheme';
import { externalUrlAllowed } from '../host/ExternalLink';
import { ShellBridge } from '../shell/ShellBridge';
import { userHome } from '../shell/Home';
import { BrowserHost, BrowserOverlay } from '../browser/BrowserHost';
import { BrowserStage } from '../browser/BrowserStage';
import { Splash } from '../ui/Splash';

// The shell exports the runtime into the user's home, then waits for a host. The host starts from a
// login shell — HiShell's, opened here, whose ~/.zshrc block runs the exported launcher detached.
// It serves the renderer over loopback; the page only ever sees that origin.

// The renderer calls these as promises (it appends .catch), so each returns one even where the
// bridge answers at once; Promise.resolve passes a bridge promise's value through unchanged. The
// backend's routes go over the page's own origin, so the settings pages work unchanged from the
// desktop's IPC bridge (desktop-bridge.ts).
const BOOTSTRAP = `const askJson = (path, init) => fetch(path, init).then((response) => (response.ok ? response.json() : null));
window.antumi = {
  platform: 'ohos',
  appVersion: () => Promise.resolve(native.appVersion()),
  getCoreEndpoint: () => native.getCoreEndpoint(),
  pickFolder: (p, t) => Promise.resolve(native.pickFolder(p, t)),
  setTheme: (t) => Promise.resolve(native.setTheme(t)),
  setLanguage: (l) => Promise.resolve(native.setLanguage(l)),
  onFullScreenChange: () => () => {},
  browserShow: (id) => Promise.resolve(native.browserShow(id === null || id === undefined ? '' : id)),
  browserBounds: (rect) => Promise.resolve(native.browserBounds(JSON.stringify(rect))),
  browserOccluded: (flag) => Promise.resolve(native.browserOccluded(flag)),
  backendAccess: () => askJson('/antumi/backend-access'),
  backendLocation: () => askJson('/antumi/backend-location'),
  setBackendLocation: (location) => fetch('/antumi/backend-location', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(location)
  }).then((response) => (response.ok ? response.json() : null)).then((done) => done === true),
  setBackendServerSaved: (request) => askJson('/antumi/backend-servers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request)
  })
}`;

const LAUNCHER_COMMAND = `sh ~/.antumi/bin/${LAUNCHER_NAME}`;
// The heartbeat of a loaded page; a slow cadence is fine because nothing but a lost host changes.
const HOST_POLL_MS = 2000;
// The waiting page's detection runs while the host boots, so it answers within a fraction of a
// second of the handshake appearing; each tick is a file read plus a loopback connect.
const WAITING_POLL_MS = 400;
// Only enough to see a host that is already up (or catch a half-written handshake on the re-read);
// a cold start has no handshake at all, and every millisecond here is a longer waiting page.
const CONNECT_TIMEOUT_MS = 400;
// The waiting tick's own budget, smaller than its interval so a tick settles before the next.
const WAITING_CONNECT_MS = 300;
// How long the copied confirmation stays on screen before it quietly disappears.
const COPIED_MARK_MS = 2000;
// Closing HiShell takes the host with it (its cgroup). After this debounce the login shell is
// opened again so the ~/.zshrc block restarts the host; bounded so a host that never comes back
// does not keep stealing the screen with terminals.
const REOPEN_DELAY_MS = 10000;
const REOPEN_MAX_ATTEMPTS = 3;

enum Stage {
  Setup,
  Working,
  Consent,
  Waiting,
  Ready,
  Failed
}

// The loaded backend's identity: '' this machine, otherwise its kind and host. A change of it is a
// switch the page must start over from.
function backendKey(host: HostFile): string {
  return host.backend === undefined ? '' : `${host.backend.kind}:${host.backend.host}`;
}

// Where the browser bridge listens, and the token that gets it in. '' is a host with no bridge to
// follow, and a change of it means a new one to connect to.
function browserKey(host: HostFile): string {
  return host.browser === undefined ? '' : `${host.browser.port}:${host.browser.token}`;
}

@Entry
@Component
struct Index {
  @State stage: Stage = Stage.Setup;
  @State fullDisk: boolean = false;
  @State error: string = '';
  @State version: string = '';
  @State hostLost: boolean = false;
  @State hookInstalled: boolean = false;
  @State starting: boolean = false;
  // The overlay's wording depends on it, so the count must render, not only count.
  @State reopenAttempts: number = 0;
  // The terminal opened and was minimized; the buffer screen says so instead of claiming a start.
  @State terminalReady: boolean = false;
  @State channelTest: string = '';
  @State channelTesting: boolean = false;
  @State webOrigin: string = '';
  @State webUrl: string = '';
  @State webEpoch: number = 0;
  @State copied: string = '';
  private controller: webview.WebviewController = new webview.WebviewController();
  private bridge: ShellBridge | null = null;
  private pollTimer: number = -1;
  private waitingTimer: number = -1;
  private loadedWebPort: number = 0;
  // Where the loaded page's backend runs ('' this machine, 'ssh:host' a server); a change flips
  // the epoch so the page starts over, as a desktop switch restarts the app.
  private loadedBackend: string = '';
  private previewScheme: PreviewScheme = new PreviewScheme();
  private startTried: boolean = false;
  // A version mismatch hands the host over once on its own; a second failed attempt is the user's.
  private takeoverTried: boolean = false;
  // One host probe in flight at a time: a host that accepts nothing would otherwise stack a
  // socket per tick while every earlier probe still hangs on its own timeout.
  private connecting: boolean = false;
  private copiedTimer: number = -1;
  private startedAt: number = 0;
  private lostAt: number = 0;
  // The shell's half of the browser bridge, and the tabs it holds. One for the life of the page: a tab
  // outlives the stage that draws it, and a host that moves is followed on the same bridge.
  private browserHost: BrowserHost | null = null;
  // Where the bridge was last reached, so a host that moved is followed rather than reconnected twice.
  private loadedBrowser: string = '';

  aboutToAppear(): void {
    // The scheme must be known to the web engine before any Web is built; the first one comes much
    // later, after the setup and the export, but registering here costs nothing and is never late.
    registerPreviewScheme();
    this.fullDisk = fullDiskGranted(this.context());
    if (this.fullDisk) {
      this.bootstrap();
    }
  }

  aboutToDisappear(): void {
    this.stopWaiting();
    if (this.pollTimer !== -1) {
      clearInterval(this.pollTimer);
      this.pollTimer = -1;
    }
    if (this.copiedTimer !== -1) {
      clearTimeout(this.copiedTimer);
      this.copiedTimer = -1;
    }
    const host = this.browserHost;
    if (host !== null) host.stop();
  }

  // Granting or revoking in Settings does not restart the app; the check aboutToAppear made is
  // stale by the time the page shows again.
  onPageShow(): void {
    const granted = fullDiskGranted(this.context());
    this.fullDisk = granted;
    if (granted) {
      if (this.stage === Stage.Setup) this.bootstrap();
      return;
    }
    if (this.stage === Stage.Setup) return;
    this.stopWaiting();
    if (this.pollTimer !== -1) {
      clearInterval(this.pollTimer);
      this.pollTimer = -1;
    }
    this.stage = Stage.Setup;
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private async bootstrap(): Promise<void> {
    this.stage = Stage.Working;
    let step = '读取运行时版本';
    try {
      const version = runtimeVersion(this.context());
      this.version = version;
      step = '导出运行时';
      // A host left running from an older runtime still executes from its directory; telling
      // ensure() which version that is keeps its files through the export and the prune.
      const known = readHostFile(userHome());
      const runningVersion = known !== null && known.core.version !== undefined ? known.core.version : '';
      await ensure(this.context(), userHome(), version, runningVersion);
      this.hookInstalled = autostartInstalled(userHome());
      if (this.hookInstalled) {
        // An app update can change the block; bring an older one up to date without asking again.
        try {
          installAutostart(userHome());
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[antumi] could not update the autostart block: ${message}`);
        }
      }
      // With no handshake at all the connect check can only burn its timeout; the host is started
      // at once instead. A cold start is the common case, and every millisecond here is a longer
      // waiting page.
      if (known === null) {
        this.startIfIdle();
      } else {
        await this.tryConnect(CONNECT_TIMEOUT_MS);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[antumi] bootstrap failed at ${step}: ${message}`);
      this.error = `${step}失败：${message}`;
      this.stage = Stage.Failed;
    }
  }

  private async tryConnect(timeoutMs: number): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    try {
      await this.probeHost(timeoutMs);
    } finally {
      this.connecting = false;
    }
  }

  private async probeHost(timeoutMs: number): Promise<void> {
    const host = await waitForHost(userHome(), timeoutMs);
    if (host === null) {
      // The shell opened but never ran the launcher; stop claiming progress and show the command.
      if (this.starting && startExpired(this.startedAt, Date.now(), false)) {
        this.starting = false;
        this.error = '没有检测到后台服务';
      }
      this.startIfIdle();
      return;
    }
    // A server's core is not this runtime's: its version is its own (it may be newer), and the
    // page's own protocol handshake says when it cannot talk. Only this machine's stack is checked
    // against the exported runtime.
    if (host.backend === undefined) {
      const running = host.core.version === undefined ? '未知' : host.core.version;
      if (running !== this.version) {
        this.enterWaiting();
        if (this.starting) {
          // The takeover is under way: the old host answers until the new one takes over the lock.
          // Past the start deadline it did not come, and the stalled page takes over from here.
          if (startExpired(this.startedAt, Date.now(), false)) {
            this.starting = false;
            this.error = `宿主版本 ${running} 与界面 ${this.version} 不一致，请重新启动服务`;
          }
          return;
        }
        // An updated app replaced the runtime; the old host is replaced the same way a desktop
        // update retires its backends. The app opens the login shell itself: its ~/.zshrc block
        // starts the new host, which takes the lock over from the old one. One automatic attempt;
        // if it does not land, the stalled page asks for the rest.
        if (this.hookInstalled && !this.takeoverTried) {
          this.takeoverTried = true;
          void this.requestStart();
          return;
        }
        // Without the hook a terminal would start nothing; the page asks the user instead.
        this.error = `宿主版本 ${running} 与界面 ${this.version} 不一致，请重新启动服务`;
        return;
      }
    }
    this.stopWaiting();
    this.error = '';
    this.load(host);
  }

  // One attempt per launch, and only where a shell can act on it: without the hook the app asks the
  // user to enable it first, rather than opening a terminal that would start nothing.
  private startIfIdle(): void {
    if (this.startTried) return;
    this.startTried = true;
    if (!this.hookInstalled) {
      this.enterWaiting();
      this.stage = Stage.Consent;
      return;
    }
    void this.requestStart();
  }

  // HiShell's login shell reads ~/.zshrc, whose block starts the host detached.
  private async requestStart(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    this.terminalReady = false;
    this.startedAt = Date.now();
    this.error = '';
    this.copied = '';
    this.enterWaiting();
    try {
      this.terminalReady = await openLoginShell(this.context());
    } catch (error) {
      // openLoginShell reports failure by returning false; a throw would strand `starting`.
      console.error(`[antumi] could not open the login terminal: ${error instanceof Error ? error.message : String(error)}`);
      this.terminalReady = false;
    }
    if (!this.terminalReady) {
      // The terminal never opened; do not spin to the start deadline while claiming it did.
      this.starting = false;
      this.error = '无法打开登录终端';
    }
  }

  private enable(): void {
    this.error = '';
    try {
      installAutostart(userHome());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[antumi] could not write the autostart block: ${message}`);
      this.hookInstalled = autostartInstalled(userHome());
      this.error = `写入 ~/.zshrc 失败：${message}`;
      return;
    }
    this.hookInstalled = true;
    void this.requestStart();
  }

  // The channel the host is started through, tested in isolation: hdcd authenticates the app's
  // key, runs a fixed command, and its output proves the whole path before the host relies on it.
  private async testChannel(): Promise<void> {
    if (this.channelTesting) return;
    this.channelTesting = true;
    this.channelTest = '正在连接 hdcd…';
    try {
      const result = await new HdcdClient(this.context()).run('echo hdcd-ok');
      this.channelTest = result.output.trim().length > 0 ? `通道正常：${result.output.trim()}` : '通道无输出';
      // A first start that missed the hdcd authorization is what left the page stalled; a working
      // channel is the missing piece, so one more automatic start is tried without waiting for a
      // manual press.
      if (this.stage === Stage.Waiting && !this.starting && this.hookInstalled) {
        this.startTried = false;
        this.startIfIdle();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.channelTest = `通道不可用：${message}`;
    }
    this.channelTesting = false;
  }

  // 重新检测 after an expired start is also a retry: probe once, and if no host answers, open the
  // login shell again. Opening it while HiShell is already up only focuses it, so this costs nothing.
  private async recheck(): Promise<void> {
    await this.tryConnect(CONNECT_TIMEOUT_MS);
    if (this.stage === Stage.Waiting && this.hookInstalled && !this.starting) {
      void this.requestStart();
    }
  }

  private skip(): void {
    this.error = '';
    this.enterWaiting();
  }

  private enterWaiting(): void {
    this.stage = Stage.Waiting;
    // A running host that died leaves its page behind; the waiting poll is the only host check now.
    if (this.pollTimer !== -1) {
      clearInterval(this.pollTimer);
      this.pollTimer = -1;
    }
    if (this.waitingTimer !== -1) return;
    this.waitingTimer = setInterval(() => {
      this.tryConnect(WAITING_CONNECT_MS).catch((error: Error) => {
        console.error(`[antumi] waiting poll failed: ${error.message}`);
      });
    }, WAITING_POLL_MS);
  }

  private stopWaiting(): void {
    if (this.waitingTimer !== -1) {
      clearInterval(this.waitingTimer);
      this.waitingTimer = -1;
    }
  }

  // One bridge for the life of the page, and the tabs it holds: a tab outlives the stage that draws
  // it, and a host that moves is followed on the same bridge rather than starting a new one.
  private browser(): BrowserHost {
    const held = this.browserHost;
    if (held !== null) return held;
    const made = new BrowserHost(this.context());
    this.browserHost = made;
    return made;
  }

  // The renderer reports what the panel did, and the host is what draws it: an id that names no tab is
  // the renderer putting the panel away.
  private panelOverlay(): BrowserOverlay {
    return new BrowserOverlay(this.browser());
  }

  // The bridge follows the host file, and only what moved: a new port or a new token is a new bridge to
  // reach, and a host with none to reach leaves nothing connected.
  //
  // An unchanged key does not mean the bridge is up. A socket that died, or a connect that failed against a
  // host that was not listening yet, leaves the same key behind with nothing on the other end of it, so
  // an unchanged key that is not connected is a bridge to reach again, and the poll keeps reaching it.
  private followBridge(host: HostFile): void {
    const key = browserKey(host);
    if (key === this.loadedBrowser && (key === '' || this.browser().connected())) return;
    this.loadedBrowser = key;
    const bridge = this.browser();
    bridge.stop();
    if (host.browser !== undefined) bridge.connect(host.browser);
  }

  private load(host: HostFile): void {
    if (this.stage === Stage.Ready) return;
    if (this.starting) {
      // HiShell took the screen to open the shell; Antumi returns now that the host answers.
      this.starting = false;
      focusSelf(this.context()).catch((error: Error) => {
        console.error(`[antumi] could not return to the foreground: ${error.message}`);
      });
    }
    this.bridge = new ShellBridge(this.context(), this.panelOverlay());
    this.webOrigin = `http://127.0.0.1:${host.webPort}`;
    this.webUrl = `${this.webOrigin}/`;
    this.loadedWebPort = host.webPort;
    this.loadedBackend = backendKey(host);
    this.followBridge(host);
    this.previewScheme.setTarget(this.webOrigin, host.backend !== undefined);
    this.hostLost = false;
    this.stage = Stage.Ready;
    this.pollTimer = setInterval(() => this.pollHost(), HOST_POLL_MS);
  }

  // The host leaves its handshake behind when it stops, so the file's presence proves nothing; a
  // refused connection does. Only a changed page port needs a reload, and it rebuilds the Web
  // because a document-start rule matches only a load driven by src.
  private pollHost(): void {
    this.checkHost().catch((error: Error) => {
      console.error(`[antumi] host poll failed: ${error.message}`);
    });
  }

  private async checkHost(): Promise<void> {
    const host = readHostFile(userHome());
    if (host === null) {
      this.noteHostLost();
      return;
    }
    const alive = await reachable(host.core.port);
    if (!alive) {
      this.noteHostLost();
      return;
    }
    this.hostLost = false;
    this.starting = false;
    this.reopenAttempts = 0;
    // The bridge follows the host file on its own: a new port or a new token is a new bridge to reach,
    // and none of that needs the page rebuilt to happen.
    this.followBridge(host);
    // A moved backend (a switch the settings page asked for, live on the host) rebuilds the Web so
    // the page starts over on the new core, as a desktop switch restarts the app; a core that
    // moved within the same backend is followed by the page itself (its connection loop re-reads
    // the endpoint), so it needs nothing here.
    if (host.webPort === this.loadedWebPort && backendKey(host) === this.loadedBackend) return;
    this.loadedWebPort = host.webPort;
    this.loadedBackend = backendKey(host);
    this.webOrigin = `http://127.0.0.1:${host.webPort}`;
    this.webUrl = `${this.webOrigin}/`;
    this.previewScheme.setTarget(this.webOrigin, host.backend !== undefined);
    // The rebuild takes the page's Web away, and the panel layer drawn over it goes with it: a tab still
    // shown on the old Web would otherwise float above the waiting screen.
    this.panelOverlay().show(null);
    this.controller = new webview.WebviewController();
    this.webEpoch += 1;
  }

  // The auto-reopen counterpart of the waiting page's start: debounce from the moment the host
  // was lost, retry while attempts remain, and leave the overlay's manual button as the last
  // resort. Unlike requestStart it keeps the Ready stage, so a host that comes back on the same
  // page port resumes instead of rebuilding.
  private noteHostLost(): void {
    if (!this.hostLost) {
      this.hostLost = true;
      this.lostAt = Date.now();
    }
    if (!this.hookInstalled || this.reopenAttempts >= REOPEN_MAX_ATTEMPTS) {
      // Attempts are spent and the last terminal never brought a host back; stop claiming a
      // reopen is in progress so the overlay shows its manual way out instead of spinning.
      if (this.starting && startExpired(this.startedAt, Date.now(), false)) {
        this.starting = false;
      }
      return;
    }
    if (this.starting && !startExpired(this.startedAt, Date.now(), false)) return;
    if (Date.now() - this.lostAt < REOPEN_DELAY_MS) return;
    void this.reopenHost();
  }

  private async reopenHost(): Promise<void> {
    this.starting = true;
    this.terminalReady = false;
    this.startedAt = Date.now();
    this.reopenAttempts += 1;
    this.lostAt = Date.now();
    try {
      this.terminalReady = await openLoginShell(this.context());
    } catch (error) {
      console.error(`[antumi] could not reopen the login terminal: ${error instanceof Error ? error.message : String(error)}`);
      this.terminalReady = false;
    }
    if (!this.terminalReady) this.starting = false;
  }

  private async copyCommand(): Promise<void> {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, LAUNCHER_COMMAND);
      await pasteboard.getSystemPasteboard().setData(data);
      this.copied = '已复制';
    } catch (error) {
      console.error(`[antumi] copy command failed: ${error instanceof Error ? error.message : String(error)}`);
      this.copied = '复制失败，请手动选择';
    }
    // Either way the mark leaves on its own instead of claiming a copy into the next attempt.
    if (this.copiedTimer !== -1) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.copied = '';
      this.copiedTimer = -1;
    }, COPIED_MARK_MS);
  }

  // webEpoch flips which branch holds the Web, so a host that moved to a new page port gets a
  // fresh Web: the document-start rule and the proxy are only in place for a src-driven load.
  @Builder
  webPage() {
    Web({ src: this.webUrl, controller: this.controller })
      // The page must see window.antumi before its own scripts run, and only this launch's
      // origin may have it. The SDK matches an IP source only by exact origin, so the rules are
      // scoped to webOrigin; the load is driven by src.
      .javaScriptOnDocumentStart([{ script: BOOTSTRAP, scriptRules: [this.webOrigin] }])
      // The preview scheme's handler goes on the controller once the Web holds it; the requests it
      // answers (antumi-preview) only ever come from the page itself, later than this.
      .onControllerAttached(() => {
        try {
          this.previewScheme.attach(this.controller);
        } catch (error) {
          console.error(`[antumi] attaching the preview scheme failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      })
      // window.open from a reply belongs to the user's browser, not to a second in-app window. Only
      // a web page or an obsidian: link may start an app, the same rule desktop main applies.
      .multiWindowAccess(true)
      .onWindowNew((event) => {
        // No in-app window is created either way, and the kernel must hear that before its wait
        // for a controller blocks the renderer: a frozen page that ignores all input.
        event.handler.setWebController(null);
        if (!externalUrlAllowed(event.targetUrl)) return;
        const want: Want = { action: 'ohos.want.action.viewData', uri: event.targetUrl };
        this.context().startAbility(want).catch(() => {
          console.error(`[antumi] no app took ${event.targetUrl}`);
        });
      })
      // Registered as an attribute, not in onControllerAttached: only this path hands an async
      // method's promise back to the page, and it is in place before the document's scripts run.
      .javaScriptProxy({
        object: this.bridge,
        name: 'native',
        methodList: ['getCoreEndpoint', 'appVersion', 'setTheme', 'setLanguage', 'pickFolder', 'disableAutostart', 'browserShow', 'browserBounds', 'browserOccluded'],
        controller: this.controller
      })
      .width('100%')
      .height('100%')
  }

  @Builder
  commandChip() {
    Text(LAUNCHER_COMMAND)
      .fontSize(13)
      .fontFamily('monospace')
      .fontColor($r('app.color.text_primary'))
      .padding({ left: 14, right: 14, top: 8, bottom: 8 })
      .backgroundColor($r('app.color.fill_quiet'))
      .borderRadius(8)
      .copyOption(CopyOptions.LocalDevice)
      .margin({ top: 8 })
  }

  @Builder
  copiedMark() {
    if (this.copied !== '') {
      Text(this.copied)
        .fontSize(12)
        .fontColor($r('app.color.text_tertiary'))
        .margin({ top: 4 })
    }
  }

  // A start that ran out of road: the reason, the command that always works, and the retries.
  @Builder
  stalledActions() {
    if (this.error !== '') {
      Text(this.error)
        .fontSize(13)
        .fontColor($r('app.color.danger_text'))
        .textAlign(TextAlign.Center)
        .margin({ top: 16 })
    }
    Text('在终端运行：')
      .fontSize(13)
      .fontColor($r('app.color.text_secondary'))
      .margin({ top: 16 })
    this.commandChip()
    Row({ space: 12 }) {
      Button('复制命令')
        .buttonStyle(ButtonStyleMode.TEXTUAL)
        .fontColor($r('app.color.text_secondary'))
        .onClick(() => this.copyCommand())
      Button('重新检测')
        .buttonStyle(ButtonStyleMode.TEXTUAL)
        .fontColor($r('app.color.text_secondary'))
        .onClick(() => {
          this.recheck().catch((error: Error) => {
            console.error(`[antumi] recheck failed: ${error.message}`);
          });
        })
    }
    .margin({ top: 10 })
    if (this.hookInstalled) {
      Button('重新启动服务')
        .backgroundColor($r('app.color.accent_action'))
        .fontColor($r('app.color.accent_text'))
        .margin({ top: 10 })
        .onClick(() => {
          void this.requestStart();
        })
    } else {
      Text('启用自动启动后，打开应用就会自动拉起服务，不必再运行命令。')
        .fontSize(12)
        .fontColor($r('app.color.text_tertiary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 12 })
      Button('启用自动启动')
        .backgroundColor($r('app.color.accent_action'))
        .fontColor($r('app.color.accent_text'))
        .margin({ top: 8 })
        .onClick(() => this.enable())
    }
    this.copiedMark()
    Button(this.channelTesting ? '测试中…' : '测试通道')
      .buttonStyle(ButtonStyleMode.TEXTUAL)
      .enabled(!this.channelTesting)
      .fontColor($r('app.color.text_tertiary'))
      .margin({ top: 12 })
      .onClick(() => {
        void this.testChannel();
      })
    if (this.channelTest !== '') {
      Text(this.channelTest)
        .fontSize(12)
        .fontColor($r('app.color.text_tertiary'))
        .maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .margin({ top: 4 })
    }
    Text('日志：~/.antumi/logs/')
      .fontSize(12)
      .fontColor($r('app.color.text_tertiary'))
      .margin({ top: 12 })
  }

  // The reconnect overlay after auto-reopen gave up, or was never possible.
  @Builder
  lostActions() {
    if (this.reopenAttempts >= REOPEN_MAX_ATTEMPTS) {
      Text('自动重连未成功')
        .fontSize(13)
        .fontColor($r('app.color.danger_text'))
        .margin({ top: 16 })
    }
    Text('在终端重新运行：')
      .fontSize(13)
      .fontColor($r('app.color.text_secondary'))
      .margin({ top: 16 })
    this.commandChip()
    Row({ space: 12 }) {
      Button('复制命令')
        .buttonStyle(ButtonStyleMode.TEXTUAL)
        .fontColor($r('app.color.text_secondary'))
        .onClick(() => this.copyCommand())
      if (this.hookInstalled) {
        Button('重新启动服务')
          .backgroundColor($r('app.color.accent_action'))
          .fontColor($r('app.color.accent_text'))
          .onClick(() => {
            void this.requestStart();
          })
      }
    }
    .margin({ top: 10 })
    this.copiedMark()
  }

  build() {
    Stack() {
      if (this.stage === Stage.Setup) {
        SetupPage({
          onGranted: () => {
            this.fullDisk = true;
            this.bootstrap();
          }
        })
      } else if (this.stage === Stage.Consent) {
        AutostartPage({
          message: this.error,
          onEnable: () => this.enable(),
          onSkip: () => this.skip()
        })
      } else if (this.stage === Stage.Ready && this.bridge !== null) {
        Stack({ alignContent: Alignment.TopStart }) {
          if (this.webEpoch % 2 === 0) {
            this.webPage()
          } else {
            this.webPage()
          }
          // The page layer sits over the renderer, at the size and place the renderer reported, and only
          // while the renderer says it is there: a tab the renderer has put away draws nothing at all.
          BrowserStage({ host: this.browserHost })
          if (this.hostLost) {
            // While a reopen is running or still has attempts left, the overlay is only a buffer:
            // no buttons, no commands, the web faintly holding its place behind the scrim.
            if (this.starting || (this.hookInstalled && this.reopenAttempts < REOPEN_MAX_ATTEMPTS)) {
              Splash({
                scrim: true,
                status: '正在重新连接后台服务…',
                hint: '终端关闭后会在十几秒内自动恢复'
              })
            } else {
              Splash({
                scrim: true,
                spinning: false,
                status: '宿主已断开'
              }) {
                this.lostActions()
              }
            }
          }
        }
        .width('100%')
        .height('100%')
      } else if (this.stage === Stage.Waiting) {
        // A start in progress owns the whole screen and shows nothing to press: the terminal is
        // opening (or has opened and the host is booting), and every button here would only
        // invite a press that breaks the flow. The stalled builder below is the way out.
        if (this.starting) {
          Splash({
            status: this.terminalReady ? '正在进入 Antumi…' : '正在启动后台服务…',
            hint: this.terminalReady ? '正在等待后台服务应答' : '正在拉起登录终端，需要几秒钟'
          })
        } else {
          Splash({
            spinning: false,
            status: '后台服务未运行'
          }) {
            this.stalledActions()
          }
        }
      } else if (this.stage === Stage.Working) {
        Splash({ status: '正在准备运行环境…' })
      } else {
        // Most paths here (an interrupted export, a failed chmod) are retryable as they are.
        Splash({
          spinning: false,
          status: this.error,
          hint: '请重新打开应用重试'
        }) {
          Button('重试')
            .backgroundColor($r('app.color.accent_action'))
            .fontColor($r('app.color.accent_text'))
            .margin({ top: 16 })
            .onClick(() => {
              this.startTried = false;
              this.reopenAttempts = 0;
              void this.bootstrap();
            })
        }
      }
    }
    .width('100%')
    .height('100%')
  }
}
