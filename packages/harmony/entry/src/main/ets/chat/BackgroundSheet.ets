import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { SmallButton } from '../common/Ui';
import { BackgroundWork, LIMIT_SOON_MS, backgroundLabel, bareCommand, canStop, isBackgroundCommand, limitAt, limitText, ranFor } from '../model/background';
import { PaletteColors } from '../model/palettes';
import { say } from '../model/words';
import { GESTURE_BAR_KEY } from '../platform/GestureBar';

// Every piece of the agent's background work, a row each: what it is, how long it has run and when
// its time limit falls, the command itself; a stop where the computer lets this phone stop it,
// which says so until the work reports stopped and leaves the list.
@Component
export struct BackgroundSheet {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(GESTURE_BAR_KEY) gestureBar: number = 0;
  @Prop work: BackgroundWork[] = [];
  @Prop now: number = 0;
  // The computer lets this phone stop work on its own (mobile-background).
  @Prop stoppable: boolean = false;
  // The item ids whose stop is on its way.
  @Prop stopping: string[] = [];
  onStop: (work: BackgroundWork) => void = () => {};

  private timing(work: BackgroundWork): string {
    const at = limitAt(work);
    return at !== null ? `${ranFor(work, this.now)} · ${limitText(at, this.now)}` : ranFor(work, this.now);
  }

  private soon(work: BackgroundWork): boolean {
    const at = limitAt(work);
    return at !== null && at - this.now <= LIMIT_SOON_MS;
  }

  build() {
    Scroll() {
      Column({ space: Space.sm }) {
        if (this.work.length === 0) {
          Text($r('app.string.background_none'))
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .textAlign(TextAlign.Center)
            .width('100%')
            .padding({ top: Space.lg })
        }
        ForEach(this.work, (work: BackgroundWork) => {
          Row({ space: Space.md }) {
            Column({ space: 2 }) {
              Text(backgroundLabel(work.tool))
                .fontSize(Type.rowTitle.size)
                .lineHeight(Type.rowTitle.line)
                .fontColor(this.colors.text)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(this.timing(work))
                .fontSize(Type.meta.size)
                .lineHeight(Type.meta.line)
                .fontColor(this.soon(work) ? this.colors.waiting : this.colors.textMuted)
              if (isBackgroundCommand(work.tool)) {
                Text(bareCommand(work.tool.input ?? work.tool.title))
                  .fontSize(Type.meta.size)
                  .fontFamily('monospace')
                  .fontColor(this.colors.textMuted)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            if (this.stoppable && canStop(work.tool)) {
              Row() {
                SmallButton({
                  label: this.stopping.indexOf(work.item.id) >= 0 ? say('background_stopping') : say('background_stop'),
                  disabled: this.stopping.indexOf(work.item.id) >= 0,
                  onTap: () => this.onStop(work)
                })
              }
              .accessibilityGroup(true)
              .accessibilityText(say('background_stop_named', backgroundLabel(work.tool)))
            }
          }
          .width('100%')
          .padding(14)
          .borderRadius(Radius.group)
          .backgroundColor(this.colors.surface)
        }, (work: BackgroundWork) => `${work.item.id}:${work.tool.status}:${this.stopping.indexOf(work.item.id) >= 0}:${Math.floor(this.now / 1000)}`)
      }
      .width('100%')
      .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl + this.gestureBar })
    }
    // As tall as its rows, as the sheet fits them: at the sheet's height a few rows sat atop an empty page.
    .width('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .backgroundColor(this.colors.bg)
  }
}
