import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { MeasureOptions, MeasureUtils } from '@kit.ArkUI';
import { PaletteColors } from '../model/palettes';
import { say } from '../model/words';
import { tap } from '../platform/Haptics';
import { WINDOW_KEY, windowRoom } from '../platform/Keyboard';

const CODE_SIZE = 13;
const CODE_LINE = 18;
const PAD_X = Space.md;
const PAD_Y = 9;
// Unfolded, it takes this share of the screen at most: the card around it stops at two fifths, and
// its title and the control that folds it again must fit in the rest without scrolling the card.
const OPEN_HEIGHT = 0.2;

// A command waiting for approval, folded to its first lines, as the Android app's command-block: one
// cut short says how long it is and unfolds in place, scrolling inside a capped height so the
// answers under it stay on screen. Nobody allows a command they could not read in full.
@Component
export struct CommandBlock {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(WINDOW_KEY) windowHeight: number = 0;
  @Prop @Watch('measure') command: string = '';
  @Prop lines: number = 4;
  // How many lines the whole command takes at this width; 0 until measured.
  @State total: number = 0;
  @State open: boolean = false;
  private textWidth: number = 0;

  // Lines are counted as the text wraps here: its height over one line's, both measured alike so
  // the user's text size cancels out.
  measure(): void {
    if (this.textWidth <= 0) return;
    const context = this.getUIContext();
    const utils: MeasureUtils = context.getMeasureUtils();
    const whole: MeasureOptions = { textContent: this.command, fontSize: CODE_SIZE, lineHeight: CODE_LINE, fontFamily: 'monospace', constraintWidth: this.textWidth };
    const one: MeasureOptions = { textContent: 'M', fontSize: CODE_SIZE, lineHeight: CODE_LINE, fontFamily: 'monospace', constraintWidth: this.textWidth };
    const wholeSize = utils.measureTextSize(whole);
    const oneSize = utils.measureTextSize(one);
    const height = typeof wholeSize.height === 'number' ? wholeSize.height : 0;
    const line = typeof oneSize.height === 'number' ? oneSize.height : 0;
    const total = line > 0 ? Math.max(1, Math.round(height / line)) : this.command.split('\n').length;
    if (total !== this.total) this.total = total;
  }

  private cut(): boolean {
    return this.total > this.lines;
  }

  build() {
    Column({ space: 6 }) {
      if (this.open) {
        Scroll() {
          Text(this.command)
            .fontSize(CODE_SIZE)
            .lineHeight(CODE_LINE)
            .fontFamily('monospace')
            .fontColor(this.colors.text)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
            .padding({ left: PAD_X, right: PAD_X, top: PAD_Y, bottom: PAD_Y })
        }
        .width('100%')
        .constraintSize({ maxHeight: Math.round(windowRoom(this.windowHeight) * OPEN_HEIGHT) })
        .scrollBar(BarState.Auto)
        .align(Alignment.Top)
        .borderRadius(Radius.tile)
        .backgroundColor(this.colors.raised)
      } else {
        Text(this.command)
          .fontSize(CODE_SIZE)
          .lineHeight(CODE_LINE)
          .fontFamily('monospace')
          .fontColor(this.colors.text)
          .maxLines(this.lines)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .padding({ left: PAD_X, right: PAD_X, top: PAD_Y, bottom: PAD_Y })
          .borderRadius(Radius.tile)
          .backgroundColor(this.colors.raised)
          .onAreaChange((_: Area, area: Area) => {
            const width = Number(area.width) - PAD_X * 2;
            if (Math.abs(width - this.textWidth) < 1) return;
            this.textWidth = width;
            this.measure();
          })
      }
      if (this.cut()) {
        Row({ space: Space.sm }) {
          if (!this.open) {
            Text(say('command_cut', this.total))
              .fontSize(Type.meta.size)
              .lineHeight(Type.meta.line)
              .fontColor(this.colors.textMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1)
          }
          Text(this.open ? $r('app.string.collapse') : $r('app.string.expand'))
            .fontSize(Type.rowSub.size)
            .fontWeight(600)
            .fontColor(this.colors.accent)
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
        .constraintSize({ minHeight: 24 })
        .accessibilityGroup(true)
        .accessibilityDescription(this.open ? $r('app.string.collapse') : $r('app.string.expand'))
        .onClick(() => {
          tap();
          this.open = !this.open;
        })
      }
    }
    .width('100%')
  }
}
