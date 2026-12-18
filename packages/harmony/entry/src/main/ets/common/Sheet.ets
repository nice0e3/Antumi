import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { say } from '../model/words';
import { tap } from '../platform/Haptics';
import { GESTURE_BAR_KEY } from '../platform/GestureBar';

// A panel rising from the bottom over the page, as the Android app's sheet.tsx: the system's sheet
// (rounded top, grabber, its title and round close button), on the page's colour so the cards in
// it stand out as on a page. Pages bind it with bindSheet(open && !locked, builder, sheetOptions(…)),
// the lock closing it as it closes the app's other sheets.

// tall: opens at half the screen and drags up to most of it, for a list that can grow; otherwise
// the sheet is as tall as what it holds, as Android's, not half the screen around two buttons.
export function sheetOptions(title: ResourceStr, colors: PaletteColors, tall: boolean, closed: () => void): SheetOptions {
  return {
    height: tall ? SheetSize.MEDIUM : SheetSize.FIT_CONTENT,
    detents: tall ? [SheetSize.MEDIUM, SheetSize.LARGE] : undefined,
    dragBar: true,
    showClose: true,
    title: { title: title },
    backgroundColor: colors.bg,
    maskColor: colors.overlay,
    onDisappear: closed
  };
}

// A sheet's content: cards and groups down the page's margin, scrolling when they outgrow it.
@Component
export struct SheetBody {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  // The sheet runs under the gesture bar: its last card stays clear of it.
  @StorageProp(GESTURE_BAR_KEY) gestureBar: number = 0;
  @BuilderParam content: () => void = nothing;

  build() {
    Scroll() {
      Column({ space: Space.md }) {
        this.content()
      }
      .width('100%')
      .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl + this.gestureBar })
    }
    .width('100%')
    // No taller than the sheet: sized to its content, a body longer than a medium sheet was cut off
    // and never scrolled. A fitted sheet still takes the content's height.
    .constraintSize({ maxHeight: '100%' })
    .scrollBar(BarState.Off)
    .align(Alignment.Top)
    .backgroundColor(this.colors.bg)
  }
}

@Builder
function nothing() {
}

export interface SheetChoice {
  value: string;
  label: string;
  // A line under the label, '' for none.
  detail: string;
}

// One pick from a list, in a card, the current ones checked, as the Android app's ChoiceList.
@Component
export struct ChoiceList {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop choices: SheetChoice[] = [];
  @Prop current: string[] = [];
  @Prop detailLines: number = 1;
  onPick: (value: string) => void = () => {};

  build() {
    Column() {
      ForEach(this.choices, (choice: SheetChoice, index: number) => {
        Row({ space: Space.md }) {
          Column({ space: 2 }) {
            Text(choice.label)
              .fontSize(Type.rowTitle.size + 1)
              .lineHeight(Type.rowTitle.line + 2)
              .fontWeight(this.current.indexOf(choice.value) >= 0 ? 600 : 400)
              .fontColor(this.colors.text)
            if (choice.detail.length > 0) {
              Text(choice.detail)
                .fontSize(Type.rowSub.size)
                .lineHeight(Type.rowSub.line)
                .fontColor(this.colors.textMuted)
                .maxLines(this.detailLines)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          if (this.current.indexOf(choice.value) >= 0) {
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(18)
              .fontColor([this.colors.selected])
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 48 })
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .border({ width: { top: index === 0 ? 0 : 0.5 }, color: { top: this.colors.border } })
        .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
        .accessibilityGroup(true)
        .accessibilityDescription(this.current.indexOf(choice.value) >= 0 ? say('current') : '')
        .onClick(() => {
          tap();
          this.onPick(choice.value);
        })
      }, (choice: SheetChoice, index: number) => `${index}:${choice.value}:${choice.label}:${this.current.indexOf(choice.value) >= 0}`)
    }
    .width('100%')
    .borderRadius(Radius.group)
    .backgroundColor(this.colors.surface)
    .clip(true)
  }
}
