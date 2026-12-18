import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Computer } from '../session/computers';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { Space } from '../common/Theme';
import { ComputerList, openComputer } from '../common/ComputerList';
import { QuotaRows } from '../common/QuotaView';
import { TabTitle, TabRefresh } from '../common/TabPage';
import { AppearanceGroup } from '../settings/AppearanceGroup';
import { BackdropGroup } from '../settings/BackdropGroup';
import { MarkdownThemeGroup } from '../settings/MarkdownThemeGroup';
import { TranslationGroup } from '../settings/TranslationGroup';
import { SecurityGroup } from '../settings/SecurityGroup';
import { ThisComputerGroup } from '../settings/ThisComputerGroup';
import { AboutGroup } from '../settings/AboutGroup';
import { endLookPreview } from '../settings/LookPreview';

// Room under the last row for the needs-you bar floating over it.
const BOTTOM_ROOM = 44 + Space.sm + Space.lg;

// The 我的 tab, in the Android app's order: the paired computers, the current one's usage, then
// the settings: 外观 with what this app adds to it (背景, Markdown 主题, 翻译), 安全, 当前电脑, 关于.
@Component
export struct MeTab {
  // Leaving the tab drops what the look groups only previewed (settings/LookPreview.ets).
  @Prop @Watch('left') shown: boolean = true;
  pathStack: NavPathStack = new NavPathStack();
  @State version: number = 0;
  @State now: number = Date.now();
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private clock: number = -1;

  aboutToAppear(): void {
    const session = sessionFor(this.context());
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
    this.version = session.version;
    // Resets count down only while the tab is seen.
    this.clock = setInterval(() => {
      if (this.shown) this.now = Date.now();
    }, 60000);
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
    clearInterval(this.clock);
    endLookPreview(this.context(), this.live());
  }

  left(): void {
    if (!this.shown) endLookPreview(this.context(), this.live());
    else this.now = Date.now();
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) this.session = sessionFor(this.context());
    return this.session;
  }

  private pick(computer: Computer): void {
    if (!openComputer(this.live(), computer)) this.pathStack.pushPathByName('pair', '');
  }

  build() {
    TabRefresh({ pulls: this.live().status === 'online', refresh: () => this.live().refresh() }) {
      Scroll() {
        Column({ space: Space.lg }) {
          TabTitle({ title: say('tab_me') })
          ComputerList({
            title: say('computers'),
            onPick: (computer: Computer) => this.pick(computer),
            onPair: () => this.pathStack.pushPathByName('pair', '')
          })
          if (this.live().computer() !== null && this.live().usage !== null) {
            QuotaRows({ usage: this.live().usage!, now: this.now })
          }
          AppearanceGroup()
          BackdropGroup()
          MarkdownThemeGroup()
          TranslationGroup()
          SecurityGroup()
          ThisComputerGroup({ onForgotten: () => this.pathStack.clear() })
          AboutGroup()
        }
        .width('100%')
        .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: BOTTOM_ROOM })
      }
      .width('100%')
      .height('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
    }
  }
}
