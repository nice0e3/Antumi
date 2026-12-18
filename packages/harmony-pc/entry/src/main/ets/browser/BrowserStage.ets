import { webview } from '@kit.ArkWeb';
import { pasteboard } from '@kit.BasicServicesKit';
import { BrowserHost, BrowserRect, BrowserTabView, BrowserViewport, DEFAULT_BROWSER_VIEWPORT } from './BrowserHost';

// The shell's page layer: one Web per tab, stacked, the panel's own above a sheet that holds the
// rest back. The renderer around it decides which tab to show, where the panel sits and whether it
// is covered; this file is the native half, putting each page where the renderer asked and passing
// the page's own events on to the host.
//
// A tab's page is given a controller and nothing else. No proxy is registered for it, so a page can
// never call back into native code, and the shell stays on the far side of every address it loads.
//
// Every page is always mounted. A page the panel is not showing lies under the sheet rather than
// hidden, because a hidden page is never laid out and never paints: it would not load an address
// given to it, would not run its scripts and could not be captured. Nor is a page ever put outside
// the stage, nor the stage allowed to collapse before the panel has told its size: ArkWeb gives a
// page a surface only for a frame it committed while laid out inside a parent with size, and a page
// that first drew without one never draws at all, however it is moved afterwards. So the stage
// keeps the panel's size, or a page's usual shape until there is a panel, every page fills it, and
// the whole layer is only carried far off screen when the panel is away: the pages under the sheet
// go on loading in it, and draw the moment the layer is brought back.
//
// The numbers arriving here are the renderer's own, in the units it reports, and are used as vp
// straight away. On a HarmonyOS PC the window lays out at the scale of the page it carries, so one
// CSS pixel is one vp here and no device-pixel correction is applied.
//
// A tab's Web lives in its own child component, not directly in the ForEach: an item whose key did
// not change is never re-run, so a page built inside the loop would keep the geometry of the frame
// it was created in and never follow the panel. The child re-renders through its @Link, which the
// stage moves on every change the renderer reports, and reads the geometry from the host directly.

const EMPTY: BrowserRect = { x: 0, y: 0, width: 0, height: 0 };

// One line of a page's right-click menu: what it says, and what it does when picked.
class ContextMenuEntry {
  label: string;
  action: () => void;

  constructor(label: string, action: () => void) {
    this.label = label;
    this.action = action;
  }
}
// Where the whole layer goes when the panel is away: far enough that no window a user could have
// reaches it, and laid out rather than clipped.
const OFFSCREEN_STAGE_X = -6000;
// Where the sheet and the panel's own page stand over the pages under it.
const SHEET_Z = 5;
const SHOWN_Z = 10;

// The size a tab's page is held at by whoever opened it, or none when it was not held.
function heldOf(tab: BrowserTabView): BrowserViewport | null {
  const held = tab.viewport;
  if (held === null || held.width <= 0 || held.height <= 0) return null;
  return held;
}

// The size the stage keeps: the panel's own while there is one, and a page's usual shape before
// the panel has ever opened. It never collapses to nothing.
function stageWidth(panel: BrowserRect): number {
  return panel.width > 0 ? panel.width : DEFAULT_BROWSER_VIEWPORT.width;
}

function stageHeight(panel: BrowserRect): number {
  return panel.height > 0 ? panel.height : DEFAULT_BROWSER_VIEWPORT.height;
}

// Where one tab's page sits inside the stage, and how big it is. The panel's own page fills the
// stage, or stands centred at the size it is held at; every other page lies under the sheet,
// filling the stage so that it stays inside it.
function tabLayout(tab: BrowserTabView, shown: string, panel: BrowserRect, occluded: boolean): BrowserRect {
  const held = heldOf(tab);
  const isShown = shown !== '' && panel.width > 0 && panel.height > 0 && !occluded && tab.id === shown;
  if (!isShown || held === null) {
    return { x: 0, y: 0, width: stageWidth(panel), height: stageHeight(panel) };
  }
  const scale = Math.min(1, panel.width / held.width, panel.height / held.height);
  const width = Math.round(held.width * scale);
  const height = Math.round(held.height * scale);
  return {
    x: Math.round((panel.width - width) / 2),
    y: Math.round((panel.height - height) / 2),
    width,
    height
  };
}

@Component
struct TabPage {
  host: BrowserHost | null = null;
  tab: BrowserTabView = {
    id: '',
    conversationId: null,
    url: '',
    title: '',
    loading: false,
    active: false,
    viewport: null,
    createdAt: 0
  };
  // The stage's heartbeat: one move per change the renderer reports, so the page follows the panel
  // without the loop that created it having to re-run.
  @Link revision: number;

  // ArkWeb raises no menu of its own on a right click: the page asks what the web says sits under
  // the pointer, keeps the result it is handed, and shows this menu beside the click until it is
  // dismissed. The nonce in the loop's keys makes a menu opened twice at different things rebuild
  // rather than hold entries of the first.
  @State menuOpen: boolean = false;
  @State menuX: number = 0;
  @State menuY: number = 0;
  @State menuEntries: ContextMenuEntry[] = [];
  @State menuNonce: number = 0;
  private menuResult: WebContextMenuResult | null = null;

  private src(): string {
    const host = this.host;
    return host === null ? '' : host.srcFor(this.tab.id);
  }

  private controller(): webview.WebviewController {
    const host = this.host;
    return host === null ? new webview.WebviewController() : host.controllerFor(this.tab.id);
  }

  // What the menu holds, from what the web reported under the pointer: the page's own way around,
  // the address a link carries, the picture under it, and what an editable field or a selection
  // allows. Nothing is asked for that the web has not already said is there.
  private menuFor(param: WebContextMenuParam, result: WebContextMenuResult): ContextMenuEntry[] {
    const entries: ContextMenuEntry[] = [];
    const host = this.host;
    const controller = this.controller();
    let canBack = false;
    let canForward = false;
    try {
      canBack = controller.accessBackward();
      canForward = controller.accessForward();
    } catch (error) {
      console.error(`[antumi] could not read the history of tab ${this.tab.id}`);
    }
    if (canBack) {
      entries.push(new ContextMenuEntry('后退', () => {
        try {
          controller.backward();
        } catch (error) {
          console.error(`[antumi] could not go back in tab ${this.tab.id}`);
        }
      }));
    }
    if (canForward) {
      entries.push(new ContextMenuEntry('前进', () => {
        try {
          controller.forward();
        } catch (error) {
          console.error(`[antumi] could not go forward in tab ${this.tab.id}`);
        }
      }));
    }
    entries.push(new ContextMenuEntry('重新加载', () => {
      try {
        controller.refresh();
      } catch (error) {
        console.error(`[antumi] could not reload tab ${this.tab.id}`);
      }
    }));
    const link = param.getLinkUrl();
    if (link !== '') {
      if (host !== null) {
        // The same road a target=_blank link takes: a tab of this tab's owner's, asked about as
        // any tab's address is. The pick is the user's touch on this tab, as the link's click
        // would have been, so the tab it opens is theirs to look at.
        entries.push(new ContextMenuEntry('在新标签页中打开链接', () => {
          host.userInput(this.tab.id);
          host.windowNew(this.tab.id, link);
        }));
      }
      entries.push(new ContextMenuEntry('复制链接地址', () => {
        const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, link);
        pasteboard.getSystemPasteboard().setData(data).catch(() => {
          console.error(`[antumi] could not copy the link of tab ${this.tab.id}`);
        });
      }));
    }
    if (param.existsImageContents()) {
      entries.push(new ContextMenuEntry('复制图片', () => {
        result.copyImage();
      }));
      entries.push(new ContextMenuEntry('保存图片', () => {
        result.saveImage();
      }));
    }
    const flags = param.getEditStateFlags();
    if (param.isEditable()) {
      if ((flags & ContextMenuEditStateFlags.CAN_CUT) !== 0) {
        entries.push(new ContextMenuEntry('剪切', () => {
          result.cut();
        }));
      }
      if ((flags & ContextMenuEditStateFlags.CAN_COPY) !== 0) {
        entries.push(new ContextMenuEntry('复制', () => {
          result.copy();
        }));
      }
      if ((flags & ContextMenuEditStateFlags.CAN_PASTE) !== 0) {
        entries.push(new ContextMenuEntry('粘贴', () => {
          result.paste();
        }));
      }
      if ((flags & ContextMenuEditStateFlags.CAN_SELECT_ALL) !== 0) {
        entries.push(new ContextMenuEntry('全选', () => {
          result.selectAll();
        }));
      }
    } else if (param.getSelectionText() !== '') {
      entries.push(new ContextMenuEntry('复制', () => {
        result.copy();
      }));
    }
    return entries;
  }

  // A picked entry runs and the menu goes; a page that has gone in the meantime does not take the
  // app with it.
  private pick(entry: ContextMenuEntry): void {
    this.menuOpen = false;
    try {
      entry.action();
    } catch (error) {
      console.error(`[antumi] a menu action failed on tab ${this.tab.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Whether this page is the one the panel is showing: it stands above the sheet, and every other
  // page lies under it.
  private onTop(): boolean {
    const host = this.host;
    if (host === null) return false;
    const panel = host.rect();
    const shown = host.shown();
    return shown !== '' && panel.width > 0 && panel.height > 0 && !host.occluded() && this.tab.id === shown;
  }

  // Read straight from the host, which was told before the stage moved the heartbeat: a page follows
  // the panel in the same breath the renderer reported it.
  private layout(): BrowserRect {
    const host = this.host;
    if (host === null) {
      return { x: 0, y: 0, width: DEFAULT_BROWSER_VIEWPORT.width, height: DEFAULT_BROWSER_VIEWPORT.height };
    }
    const rect = tabLayout(this.tab, host.shown(), host.rect(), host.occluded());
    console.error(`[antumi] tab layout: tab=${this.tab.id} at ${rect.x},${rect.y} ${rect.width}x${rect.height} (rev ${this.revision})`);
    return rect;
  }

  @Builder
  contextMenu() {
    Menu() {
      ForEach(this.menuEntries, (entry: ContextMenuEntry) => {
        MenuItem({ content: entry.label })
          .onClick(() => {
            this.pick(entry);
          })
      }, (entry: ContextMenuEntry, index: number) => `${index} ${entry.label} ${this.menuNonce}`)
    }
  }

  build() {
    Web({ src: this.src(), controller: this.controller() })
      .id('antumi-web-' + this.tab.id)
      .javaScriptAccess(true)
      .domStorageAccess(true)
      .fileAccess(false)
      .zoomAccess(false)
      .geolocationAccess(false)
      .multiWindowAccess(true)
      .onControllerAttached(() => {
        console.error(`[antumi] web attached for tab ${this.tab.id}`);
        const host = this.host;
        if (host !== null) host.webAttached(this.tab.id);
      })
      .onPageBegin(() => {
        const host = this.host;
        if (host !== null) host.pageBegin(this.tab.id);
      })
      .onPageEnd(() => {
        const host = this.host;
        if (host !== null) host.pageEnd(this.tab.id);
      })
      .onTitleReceive((event) => {
        const host = this.host;
        if (host === null) return;
        host.pageTitle(this.tab.id, event.title);
      })
      // A line the page printed is kept for the agent, and still goes to the system's own console:
      // taking it would only take it away from whoever is watching the log.
      .onConsole((event) => {
        const host = this.host;
        if (host !== null) {
          host.consoleMessage(this.tab.id, event.message.getMessageLevel(), event.message.getMessage());
        }
        return false;
      })
      // A load the page asked for goes through the same gate as one the user typed: an address the
      // shell has not been allowed to reach is held here, and the tab stays where it is.
      .onLoadIntercept((event) => {
        const host = this.host;
        return host === null ? true : host.intercept(this.tab.id, event.data.getRequestUrl(), event.data.isMainFrame());
      })
      // A window the page raised never opens: the address becomes a tab of the same owner's,
      // which the gate asks about as any tab's, and the page keeps no handle on the window.
      .onWindowNew((event) => {
        event.handler.setWebController(null);
        const host = this.host;
        if (host !== null) host.windowNew(this.tab.id, event.targetUrl);
      })
      .onErrorReceive((event) => {
        console.error(`[antumi] ${event.request.getRequestUrl()} did not load: ${event.error.getErrorInfo()}`);
        const host = this.host;
        if (host !== null) host.pageFailed(this.tab.id, event.request.getRequestUrl(), event.request.isMainFrame());
      })
      // A tap in the page is the user's, and the host hears of it once.
      .onTouch((event) => {
        if (event.type === TouchType.Down) {
          const host = this.host;
          if (host !== null) host.userInput(this.tab.id);
        }
      })
      // A key the user holds down is the user's too, and the host has no other way to hear it: without
      // this, typing for a few seconds would look like the user having left, and the gate would let the
      // agent go on. The key is not taken, so the page reads it as usual.
      .onInterceptKeyEvent((event) => {
        if (event.type === KeyType.Down) {
          const host = this.host;
          if (host !== null) host.userInput(this.tab.id);
        }
        return false;
      })
      // A right click on the page opens the page's own menu, built from what the web said sits
      // under the pointer. The coordinates arrive in physical pixels, relative to the page.
      .onContextMenuShow((event) => {
        this.menuResult = event.result;
        this.menuEntries = this.menuFor(event.param, event.result);
        this.menuNonce += 1;
        const ui = this.getUIContext();
        this.menuX = Math.max(ui.px2vp(event.param.x()), 0);
        this.menuY = Math.max(ui.px2vp(event.param.y()), 0);
        this.menuOpen = true;
        return true;
      })
      .bindPopup(this.menuOpen, {
        builder: this.contextMenu(),
        enableArrow: false,
        placement: Placement.LeftTop,
        offset: { x: this.menuX, y: this.menuY },
        mask: false,
        onStateChange: (state) => {
          if (!state.isVisible) {
            this.menuOpen = false;
            const result = this.menuResult;
            if (result !== null) result.closeContextMenu();
          }
        }
      })
      .position({ x: this.layout().x, y: this.layout().y })
      .width(this.layout().width)
      .height(this.layout().height)
      .zIndex(this.onTop() ? SHOWN_Z : 0)
  }
}

@Component
export struct BrowserStage {
  host: BrowserHost | null = null;
  // The host is the one thing that changes, and a plain member is written once, so the stage keeps its own
  // copy and re-reads it whenever the host says it moved.
  @State tabs: BrowserTabView[] = [];
  @State shown: string = '';
  @State panel: BrowserRect = EMPTY;
  @State occluded: boolean = false;
  // What a page in the loop follows: moved once per read, so a tab whose key never changed still
  // hears that the panel did.
  @State revision: number = 0;

  aboutToAppear(): void {
    const host = this.host;
    if (host !== null) {
      host.setOnChanged(() => {
        this.read();
      });
      // The capture of what a tab drew needs the UI the layer lives in; the layer is the one that has it.
      host.setUi(this.getUIContext());
    }
    this.read();
  }

  aboutToDisappear(): void {
    const host = this.host;
    if (host !== null) host.setOnChanged(() => {});
  }

  // A copy, not the host's own object, so every move the host makes is a move the stage sees. What each
  // page will be laid out at is told back too, so a capture can scale what the page reports in CSS
  // pixels to what the capture actually holds.
  private read(): void {
    const host = this.host;
    if (host === null) {
      this.tabs = [];
      this.shown = '';
      this.panel = EMPTY;
      this.occluded = false;
      this.revision += 1;
      return;
    }
    const given = host.rect();
    this.tabs = host.tabs();
    this.shown = host.shown();
    this.panel = { x: given.x, y: given.y, width: given.width, height: given.height };
    this.occluded = host.occluded();
    this.revision += 1;
    for (let i = 0; i < this.tabs.length; i++) {
      const tab = this.tabs[i];
      const layout = tabLayout(tab, this.shown, this.panel, this.occluded);
      host.laidAt(tab.id, layout.width, layout.height);
    }
  }

  // Whether the panel is on screen at all: one tab asked for, a panel with size to it, and nothing the
  // renderer has put over it.
  private panelOpen(): boolean {
    return this.shown !== '' && this.panel.width > 0 && this.panel.height > 0 && !this.occluded;
  }

  private stageX(): number {
    return this.panelOpen() ? this.panel.x : OFFSCREEN_STAGE_X;
  }

  private stageY(): number {
    return this.panelOpen() ? this.panel.y : 0;
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // The sheet between the pages: it holds the pages under the panel's own back, stands where the
      // renderer's quiet ground would around a page held at less than the panel's size, and takes the
      // touch one of them would otherwise read.
      Column()
        .position({ x: 0, y: 0 })
        .width(stageWidth(this.panel))
        .height(stageHeight(this.panel))
        .backgroundColor('#EEEEEE')
        .hitTestBehavior(HitTestMode.Block)
        .zIndex(SHEET_Z)
      ForEach(this.tabs, (tab: BrowserTabView) => {
        TabPage({
          host: this.host,
          tab: tab,
          revision: this.revision
        })
      }, (tab: BrowserTabView) => tab.id)
    }
    .position({ x: this.stageX(), y: this.stageY() })
    .width(stageWidth(this.panel))
    .height(stageHeight(this.panel))
  }
}
