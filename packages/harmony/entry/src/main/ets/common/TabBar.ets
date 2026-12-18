import { PALETTE_KEY, Bars, Type, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { HOME_TABS, tabCount } from '../model/home-tabs';
import { say } from '../model/words';
import { tap } from '../platform/Haptics';
import { GESTURE_BAR_KEY } from '../platform/GestureBar';

// The home page's bottom bar, as the Android app's tab-bar.tsx: the tabs with their labels, the
// picked one in the accent, how many wait on the user on 会话 and 任务.

interface TabLook {
  icon: Resource;
  label: string;
}

// A tab's mark and word.
function lookOf(tab: string): TabLook {
  if (tab === 'tasks') return { icon: $r('sys.symbol.checkmark_square_on_square'), label: 'tab_tasks' };
  if (tab === 'agents') return { icon: $r('sys.symbol.robot'), label: 'tab_agents' };
  if (tab === 'me') return { icon: $r('sys.symbol.person'), label: 'tab_me' };
  return { icon: $r('sys.symbol.ellipsis_message'), label: 'tab_conversations' };
}

// Lucide's bot on its 24 grid (corners as curves, so every number scales), scaled to px: a
// Path's commands are in px, not vp.
const BOT = 'M12 8V4H8 M2 14h2 M20 14h2 M15 13v2 M9 13v2 M6 8H18Q20 8 20 10V18Q20 20 18 20H6Q4 20 4 18V10Q4 8 6 8Z';

function botPath(px: number): string {
  return BOT.replace(/\d+(\.\d+)?/g, (n: string) => `${Number(n) * px}`);
}

@Component
export struct TabBar {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(GESTURE_BAR_KEY) gestureBar: number = 0;
  @Prop tab: string = 'conversations';
  @Prop waiting: number = 0;
  @Prop review: number = 0;
  onPick: (tab: string) => void = () => {};

  @Builder
  Mark(each: string) {
    if (each === 'agents') {
      // Lucide's bot, as on Android: the system's robot symbol is another platform's mascot.
      Path()
        .commands(botPath(this.getUIContext().vp2px(1)))
        .width(24)
        .height(24)
        .fill(Color.Transparent)
        .stroke(each === this.tab ? this.colors.selected : this.colors.text3)
        .strokeWidth(each === this.tab ? 2.25 : 1.75)
        .strokeLineCap(LineCapStyle.Round)
        .strokeLineJoin(LineJoinStyle.Round)
    } else {
      SymbolGlyph(lookOf(each).icon)
        .fontSize(24)
        .fontWeight(each === this.tab ? FontWeight.Bold : FontWeight.Normal)
        .fontColor([each === this.tab ? this.colors.selected : this.colors.text3])
    }
  }

  // Placed as Android's: just right of the tab's middle, near the bar's top edge.
  @Builder
  Count(count: number) {
    Text(count > 99 ? '99+' : `${count}`)
      .fontSize(Type.badge.size)
      .lineHeight(Type.badge.line)
      .fontWeight(Type.badge.weight)
      .fontColor(this.colors.onStatus)
      .textAlign(TextAlign.Center)
      .constraintSize({ minWidth: 20 })
      .height(20)
      .padding({ left: 5, right: 5 })
      .borderRadius(10)
      .border({ width: 2, color: this.colors.surface })
      .backgroundColor(this.colors.waiting)
      .position({ x: '50%', y: 4 })
      .markAnchor({ x: -5, y: 0 })
  }

  build() {
    Row() {
      ForEach(HOME_TABS, (each: string) => {
        Column({ space: 3 }) {
          this.Mark(each)
          Text(say(lookOf(each).label))
            .fontSize(Type.tabLabel.size)
            .lineHeight(Type.tabLabel.line)
            .fontWeight(Type.tabLabel.weight)
            .fontColor(each === this.tab ? this.colors.selected : this.colors.text3)
          if (tabCount(each, this.waiting, this.review) > 0) {
            this.Count(tabCount(each, this.waiting, this.review))
          }
        }
        .layoutWeight(1)
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .accessibilityGroup(true)
        .accessibilityText(tabCount(each, this.waiting, this.review) > 0 ? `${say(lookOf(each).label)} · ${tabCount(each, this.waiting, this.review)}` : say(lookOf(each).label))
        .accessibilitySelected(each === this.tab)
        .onClick(() => {
          if (each !== this.tab) tap();
          this.onPick(each);
        })
      }, (each: string) => `${each}:${each === this.tab}:${tabCount(each, this.waiting, this.review)}`)
    }
    .width('100%')
    // The home page reaches under the gesture bar; the bar's colour runs on under it, its tabs above.
    .height(Bars.tab + this.gestureBar)
    .padding({ bottom: this.gestureBar })
    .backgroundColor(this.colors.surface)
    .border({ width: { top: 0.5 }, color: this.colors.border })
  }
}
