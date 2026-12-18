import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Computer } from '../session/computers';
import { waitingCount } from '../model/listed-conversations';
import { tasksToReview } from '../model/task-board';
import { backGoesHome, needsYouShown } from '../model/home-tabs';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { BackdropView } from '../common/BackdropView';
import { askToUnlock, LOCKED_KEY } from '../platform/AppLock';
import { IconButton, NoticeToast } from '../common/Ui';
import { TabBar } from '../common/TabBar';
import { KEYBOARD_KEY } from '../platform/Keyboard';
import { NeedsYouBar } from '../common/NeedsYou';
import { ComputerList, linkColor, openComputer } from '../common/ComputerList';
import { SheetBody, sheetOptions } from '../common/Sheet';
import { barGlass } from '../common/Glass';
import { withAlpha } from '../model/backdrops';
import { tap } from '../platform/Haptics';
import { ConversationsTab } from '../tabs/ConversationsTab';
import { TasksTab } from '../tabs/TasksTab';
import { AgentsTab } from '../tabs/AgentsTab';
import { MeTab } from '../tabs/MeTab';

// The home page: the tabs (会话 · 任务 · 智能体 · 我的) over the bottom bar, as the Android app's
// HomeScreen. It hosts the app's Navigation: pairing, each chat, a task and the new pages are its
// destinations (resources/base/profile/route_map.json), pushed over the tabs on a phone and beside
// them on a wide screen (NavigationMode.Auto), where the tabs and their bar stay in the left pane.
// The title bar is the Navigation's own, as before (its safe area and glass): the computer button
// at its left, the tab's actions at its right; each tab's large title scrolls with its rows.
@Entry
@Component
struct Index {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @StorageProp(KEYBOARD_KEY) keyboard: number = 0;
  @State version: number = 0;
  @State tab: string = 'conversations';
  // A tab is built on its first visit and kept from then on, so its scroll and state survive.
  @State visited: string[] = ['conversations'];
  @State computersOpen: boolean = false;
  // Whether 会话's 等你 section leaves out some of what waits (scrolled away, or narrowed).
  @State waitingHidden: boolean = false;
  // Whether 会话's search field is open, from the header's search button.
  @State searching: boolean = false;
  private pathStack: NavPathStack = new NavPathStack();
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.openTapped();
    });
    this.version = session.version;
    // A push tapped with the app closed: its chat once the list is up.
    setTimeout(() => this.openTapped(), 0);
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  onPageShow(): void {
    this.version = this.live().version;
  }

  // Back on another tab returns to 会话 first; on 会话 it leaves the app.
  onBackPress(): boolean | void {
    if (!backGoesHome(this.tab, this.pathStack.size(), this.live().locked)) return false;
    this.pick('conversations');
    return true;
  }

  // The session, read through the change counter so that whatever shows it redraws on a change:
  // ArkUI redraws only what read a state that changed.
  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  // The conversation a tapped push names, over whatever was open.
  private openTapped(): void {
    const id = this.live().takeOpening();
    if (id === null) return;
    this.pathStack.clear(false);
    this.pathStack.pushPathByName('chat', id, false);
  }

  private pick(tab: string): void {
    this.tab = tab;
    if (this.visited.indexOf(tab) < 0) this.visited = this.visited.concat([tab]);
  }

  private pair(): void {
    this.pathStack.pushPathByName('pair', '');
  }

  private switchTo(computer: Computer): void {
    this.computersOpen = false;
    if (!openComputer(this.live(), computer)) this.pair();
  }

  private waiting(): number {
    return waitingCount(this.live().conversations.values(), this.live().tasks);
  }

  private review(): number {
    return tasksToReview(this.live().tasks.values());
  }

  private operates(): boolean {
    return this.live().status === 'online' && this.live().canOperate();
  }

  private shown(tab: string): boolean {
    return this.tab === tab && !this.locked;
  }

  // The current computer and how its link stands; tapped, the sheet to switch computers.
  @Builder
  HostButton() {
    Row({ space: 7 }) {
      Circle()
        .width(7)
        .height(7)
        .fill(linkColor(this.colors, this.live().computer() !== null ? this.live().status : 'idle'))
      Text(this.live().computer() !== null ? this.live().computer()!.name : say('app_name'))
        .fontSize(15)
        .fontWeight(600)
        .fontColor(this.colors.text)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1)
      SymbolGlyph($r('sys.symbol.chevron_down'))
        .fontSize(16)
        .fontColor([this.colors.text3])
        .flexShrink(0)
    }
    .height(36)
    .padding({ left: Space.md })
    .accessibilityGroup(true)
    .accessibilityText(say('switch_computer'))
    .onClick(() => {
      tap();
      this.computersOpen = true;
    })
    .bindSheet(this.computersOpen && !this.locked, this.ComputersSheet(), sheetOptions($r('app.string.computers'), this.colors, false, () => {
      this.computersOpen = false;
    }))
  }

  @Builder
  ComputersSheet() {
    SheetBody() {
      ComputerList({
        separatePair: true,
        onPick: (computer: Computer) => this.switchTo(computer),
        onPair: () => {
          this.computersOpen = false;
          this.pair();
        }
      })
    }
  }

  // The tab's actions: search and, for a phone that operates, a new conversation on 会话; a new
  // task on 任务.
  @Builder
  Actions() {
    Row({ space: Space.sm }) {
      if (this.tab === 'conversations') {
        IconButton({ icon: $r('sys.symbol.magnifyingglass'), label: say('search_conversations'), onTap: () => {
          this.searching = !this.searching;
        } })
        if (this.operates()) {
          IconButton({ icon: $r('sys.symbol.square_and_pencil'), label: say('new_conversation'), onTap: () => this.pathStack.pushPathByName('new', '') })
        }
      } else if (this.tab === 'tasks' && this.operates()) {
        IconButton({ icon: $r('sys.symbol.plus'), label: say('new_task'), onTap: () => this.pathStack.pushPathByName('newTask', '') })
      }
    }
    .padding({ right: Space.md })
  }

  // Each tab is mounted once visited and hidden, not dropped, while another is picked.
  @Builder
  Tabs() {
    Stack({ alignContent: Alignment.Bottom }) {
      if (this.visited.indexOf('conversations') >= 0) {
        ConversationsTab({
          shown: this.shown('conversations'),
          pathStack: this.pathStack,
          searchOpen: this.searching,
          onSearchClose: () => {
            this.searching = false;
          },
          onWaitingHidden: (hidden: boolean) => {
            this.waitingHidden = hidden;
          }
        })
          .visibility(this.tab === 'conversations' ? Visibility.Visible : Visibility.None)
      }
      if (this.visited.indexOf('tasks') >= 0) {
        TasksTab({ shown: this.shown('tasks'), pathStack: this.pathStack })
          .visibility(this.tab === 'tasks' ? Visibility.Visible : Visibility.None)
      }
      if (this.visited.indexOf('agents') >= 0) {
        AgentsTab({ shown: this.shown('agents'), pathStack: this.pathStack })
          .visibility(this.tab === 'agents' ? Visibility.Visible : Visibility.None)
      }
      if (this.visited.indexOf('me') >= 0) {
        MeTab({ shown: this.shown('me'), pathStack: this.pathStack })
          .visibility(this.tab === 'me' ? Visibility.Visible : Visibility.None)
      }
      Column({ space: Space.sm }) {
        NoticeToast({ text: this.live().notice ?? '', onDismiss: () => this.live().dismissNotice() })
        // On every tab while something waits; 会话 puts it first on its own until it scrolls away.
        if (needsYouShown(this.tab, this.waiting(), this.waitingHidden) && this.keyboard <= 0) {
          NeedsYouBar({ pathStack: this.pathStack })
        }
      }
      .width('100%')
      .padding({ left: Space.md, right: Space.md, bottom: Space.sm })
      .hitTestBehavior(HitTestMode.Transparent)
    }
    .width('100%')
    .layoutWeight(1)
  }

  @Builder
  Home() {
    Column() {
      this.Tabs()
      // Under the keyboard, as on Android: risen above it, the bar sat over search's results.
      if (this.keyboard <= 0) {
        TabBar({ tab: this.tab, waiting: this.waiting(), review: this.review(), onPick: (tab: string) => this.pick(tab) })
      }
    }
    .width('100%')
    // Laid out under the gesture bar too, so that the tab bar's colour reaches the screen's edge;
    // the bar keeps its tabs above it (TabBar pads by the gesture bar).
    .height(LayoutPolicy.matchParent)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.BOTTOM])
  }

  @Builder
  Empty() {
    Column({ space: Space.md }) {
      Image($r('app.media.start_icon'))
        .width(88)
        .height(88)
        .borderRadius(22)
        .margin({ bottom: Space.sm })
      Text($r('app.string.no_computer_title'))
        .fontSize(Type.navTitle.size)
        .lineHeight(Type.navTitle.line)
        .fontWeight(Type.navTitle.weight)
        .fontColor(this.colors.text)
      Text($r('app.string.no_computer_body'))
        .fontSize(Type.rowSub.size)
        .lineHeight(Type.rowSub.line)
        .fontColor(this.colors.textMuted)
        .textAlign(TextAlign.Center)
      Button() {
        Row({ space: Space.sm }) {
          SymbolGlyph($r('sys.symbol.qrcode'))
            .fontSize(18)
            .fontColor([this.colors.primaryText])
          Text($r('app.string.pair_computer'))
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.colors.primaryText)
        }
      }
      .width('100%')
      .height(46)
      .margin({ top: Space.sm })
      .borderRadius(Radius.control)
      .backgroundColor(this.colors.primary)
      .onClick(() => this.pair())
    }
    .width('100%')
    .padding({ top: 48, left: Space.xxl, right: Space.xxl })
  }

  private async unlock(): Promise<void> {
    if (await askToUnlock()) this.live().unlock();
  }

  @Builder
  Locked() {
    Column({ space: Space.lg }) {
      SymbolGlyph($r('sys.symbol.lock'))
        .fontSize(40)
        .fontColor([this.colors.accent])
      Text($r('app.string.app_name'))
        .fontSize(22)
        .fontWeight(FontWeight.Bold)
        .fontColor(this.colors.text)
      Button($r('app.string.unlock'))
        .backgroundColor(this.colors.primary)
        .fontColor(this.colors.primaryText)
        .onClick(() => {
          this.unlock();
        })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .backgroundColor(this.colors.bg)
    .onAppear(() => {
      this.unlock();
    })
  }

  build() {
    Stack() {
      // The user's background, behind every page; the pages' ground is see-through over it.
      BackdropView()
      Navigation(this.pathStack) {
        if (this.live().computers.length === 0) {
          this.Empty()
        } else {
          this.Home()
        }
      }
      .titleMode(NavigationTitleMode.Mini)
      .title(this.HostButton(), {
        barStyle: BarStyle.SAFE_AREA_PADDING, backgroundColor: withAlpha(this.colors.bg, 0.6), backgroundBlurStyle: BlurStyle.COMPONENT_THICK, systemMaterial: barGlass()
      })
      .hideTitleBar(this.live().computers.length === 0)
      // Mini mode draws a back arrow on the home page itself, which has nowhere to go back to.
      .hideBackButton(true)
      .menus(this.Actions())
      .mode(NavigationMode.Auto)
      // Room in the left pane of a wide screen for the tabs' rows and their bar.
      .navBarWidth(320)
      .backgroundColor(this.colors.bg)
      if (this.live().locked) {
        this.Locked()
      }
    }
  }
}
