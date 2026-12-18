import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { SectionLabel } from './Ui';
import { tap } from '../platform/Haptics';
import { TaskGlyphView } from './StatusGlyph';

// Rows grouped in one rounded card on the page's colour, as the Android app's ListGroup: a section
// label with its count above, the hairline between rows starting where a row's text starts.

// A row's side padding, and where its text starts after a 28 vp icon tile.
export const ROW_PADDING = 14;
export const ROW_TILE = 28;
export const ROW_TILE_INSET = ROW_PADDING + ROW_TILE + Space.md;

@Component
export struct ListGroup {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop title: string = '';
  @Prop count: number = -1;
  // A task status whose mark leads the label (StatusGlyph.ets), '' for none.
  @Prop taskStatus: string = '';
  @Prop footer: string = '';
  @BuilderParam rows: () => void = noRows;

  build() {
    Column({ space: 6 }) {
      if (this.title.length > 0) {
        Row({ space: 6 }) {
          if (this.taskStatus.length > 0) {
            TaskGlyphView({ status: this.taskStatus })
          }
          SectionLabel({ title: this.title, count: this.count })
        }
        .width('100%')
        .padding({ left: Space.md, right: Space.md })
        .accessibilityGroup(true)
      }
      Column() {
        this.rows()
      }
      .width('100%')
      .borderRadius(Radius.group)
      .backgroundColor(this.colors.surface)
      .clip(true)
      if (this.footer.length > 0) {
        Text(this.footer)
          .fontSize(Type.meta.size)
          .lineHeight(Type.meta.line)
          .fontColor(this.colors.text3)
          .padding({ left: Space.md, right: Space.md })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}

@Builder
function noRows() {
}

// The hairline above every row but a group's first, from where its text starts to the right edge.
@Builder
export function RowDivider(first: boolean, inset: number, color: string) {
  if (!first) {
    Divider()
      .color(color)
      .strokeWidth(0.5)
      .margin({ left: inset })
  }
}

// A setting or a link: an optional icon tile, a title and a line under it, a value or a chevron at
// the right. tone: danger draws the title and tile in the danger colour.
@Component
export struct ListRow {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource | null = null;
  @Prop title: string = '';
  @Prop subtitle: string = '';
  // muted, waiting, running, success or danger
  @Prop subtitleTone: string = 'muted';
  @Prop subtitleLines: number = 1;
  @Prop value: string = '';
  @Prop tone: string = '';
  @Prop chevron: boolean = false;
  @Prop first: boolean = false;
  onTap: (() => void) | null = null;

  private subtitleColor(): string {
    if (this.subtitleTone === 'waiting') return this.colors.waiting;
    if (this.subtitleTone === 'running') return this.colors.running;
    if (this.subtitleTone === 'success') return this.colors.success;
    if (this.subtitleTone === 'danger') return this.colors.danger;
    return this.colors.textMuted;
  }

  build() {
    Column() {
      RowDivider(this.first, this.icon !== null ? ROW_TILE_INSET : ROW_PADDING, this.colors.border)
      Row({ space: Space.md }) {
        if (this.icon !== null) {
          RowTile({ icon: this.icon, tone: this.tone })
        }
        Column({ space: 2 }) {
          Text(this.title)
            .fontSize(Type.rowTitle.size)
            .lineHeight(Type.rowTitle.line)
            .fontColor(this.tone === 'danger' ? this.colors.danger : this.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.subtitle.length > 0) {
            Text(this.subtitle)
              .fontSize(Type.rowSub.size)
              .lineHeight(Type.rowSub.line)
              .fontColor(this.subtitleColor())
              .maxLines(this.subtitleLines)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        if (this.value.length > 0) {
          Text(this.value)
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: '50%' })
        }
        if (this.chevron) {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(16)
            .fontColor([this.colors.text3])
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: 10 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.onTap !== null ? this.colors.press : Color.Transparent) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .onClick(() => {
      if (this.onTap === null) return;
      tap();
      this.onTap();
    })
  }
}

// A setting that is on or off: the row with a switch at its right, the track in the accent.
@Component
export struct SwitchRow {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource | null = null;
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop subtitleLines: number = 3;
  @Prop isOn: boolean = false;
  @Prop disabled: boolean = false;
  @Prop first: boolean = false;
  onChange: (on: boolean) => void = () => {};

  build() {
    Column() {
      RowDivider(this.first, this.icon !== null ? ROW_TILE_INSET : ROW_PADDING, this.colors.border)
      Row({ space: Space.md }) {
        if (this.icon !== null) {
          RowTile({ icon: this.icon, tone: '' })
        }
        Column({ space: 2 }) {
          Text(this.title)
            .fontSize(Type.rowTitle.size)
            .lineHeight(Type.rowTitle.line)
            .fontColor(this.colors.text)
          if (this.subtitle.length > 0) {
            Text(this.subtitle)
              .fontSize(Type.rowSub.size)
              .lineHeight(Type.rowSub.line)
              .fontColor(this.colors.textMuted)
              .maxLines(this.subtitleLines)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.isOn })
          .enabled(!this.disabled)
          .selectedColor(this.colors.primary)
          .accessibilityText(this.title)
          .onChange((on: boolean) => this.onChange(on))
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: 10 })
    }
    .width('100%')
  }
}

// A row's leading icon on a 28 vp tile: the raised fill, or the danger tint.
@Component
export struct RowTile {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource = $r('sys.symbol.gearshape');
  @Prop tone: string = '';

  build() {
    Column() {
      SymbolGlyph(this.icon)
        .fontSize(16)
        .fontColor([this.tone === 'danger' ? this.colors.danger : this.colors.text])
    }
    .width(ROW_TILE)
    .height(ROW_TILE)
    .borderRadius(Radius.sm)
    .backgroundColor(this.tone === 'danger' ? this.colors.dangerSoft : this.colors.raised)
    .justifyContent(FlexAlign.Center)
    .accessibilityLevel('no')
  }
}

// A quiet last row of a group: 「还有 N 条」 that opens the rest, or the fold of finished tasks.
// glyph: a task status whose mark leads it, '' for none; inset: where its text starts.
@Component
export struct MoreRow {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop label: string = '';
  @Prop expanded: boolean = false;
  @Prop glyph: string = '';
  @Prop first: boolean = false;
  onTap: () => void = () => {};

  build() {
    Column() {
      RowDivider(this.first, 40, this.colors.border)
      Row({ space: 4 }) {
        Column() {
          if (this.glyph.length > 0) {
            TaskGlyphView({ status: this.glyph })
          }
        }
        .width(24)
        .alignItems(HorizontalAlign.Center)
        Text(this.label)
          .fontSize(Type.rowSub.size)
          .fontColor(this.colors.textMuted)
          .maxLines(1)
          .layoutWeight(1)
        SymbolGlyph(this.expanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
          .fontSize(16)
          .fontColor([this.colors.text3])
      }
      .width('100%')
      .constraintSize({ minHeight: 44 })
      .padding({ left: 12, right: 14 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .onClick(() => {
      tap();
      this.onTap();
    })
  }
}
