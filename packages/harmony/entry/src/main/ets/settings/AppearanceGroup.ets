import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PALETTES, PaletteColors, THEME_MODES, paletteColors } from '../model/palettes';
import { ListGroup, ROW_PADDING, ROW_TILE_INSET, RowDivider, RowTile } from '../common/ListGroup';
import { Segmented } from '../common/Ui';
import { tap } from '../platform/Haptics';
import { GroupFooter, showSaved } from './LookPreview';

// 外观: the palette and light, dark or the system's, as the desktop offers them.
@Component
export struct AppearanceGroup {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @State version: number = 0;
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.context());
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) this.session = sessionFor(this.context());
    return this.session;
  }

  private pickPalette(palette: string): void {
    this.live().setPalette(palette);
    showSaved(this.context(), this.live());
  }

  private pickThemeMode(mode: string): void {
    this.live().setThemeMode(mode);
    showSaved(this.context(), this.live());
  }

  // A palette as a small card split down the middle, its light side and its dark side, each the
  // canvas with the accent on it.
  @Builder
  Swatch(palette: string) {
    Row() {
      Column() {
        Circle()
          .width(10)
          .height(10)
          .fill(paletteColors(palette, false).accent)
      }
      .layoutWeight(1)
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .backgroundColor(paletteColors(palette, false).bg)
      Column() {
        Circle()
          .width(10)
          .height(10)
          .fill(paletteColors(palette, true).accent)
      }
      .layoutWeight(1)
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .backgroundColor(paletteColors(palette, true).bg)
    }
    .width(56)
    .height(36)
    .borderRadius(Radius.sm)
    .clip(true)
    .border({ width: 1, color: this.colors.borderStrong })
  }

  @Builder
  Rows() {
    Column({ space: Space.sm }) {
      Row({ space: Space.md }) {
        RowTile({ icon: $r('sys.symbol.paintpalette') })
        Text($r('app.string.palette'))
          .fontSize(Type.rowTitle.size)
          .fontColor(this.colors.text)
          .layoutWeight(1)
      }
      .width('100%')
      Scroll() {
        Row({ space: Space.md }) {
          ForEach(PALETTES, (palette: string) => {
            Column({ space: Space.xs }) {
              this.Swatch(palette)
              Text(say(`palette_${palette}`))
                .fontSize(Type.meta.size)
                .fontWeight(palette === this.live().palette ? 600 : 400)
                .fontColor(palette === this.live().palette ? this.colors.selected : this.colors.textMuted)
            }
            .padding(Space.xs)
            .borderRadius(Radius.md)
            .border({ width: 1.5, color: palette === this.live().palette ? this.colors.selected : Color.Transparent })
            .accessibilityGroup(true)
            .accessibilityText(`${say(`palette_${palette}`)}：${say(`palette_${palette}_origin`)}`)
            .accessibilityDescription(palette === this.live().palette ? say('current') : '')
            .onClick(() => {
              tap();
              this.pickPalette(palette);
            })
          }, (palette: string) => `${palette}:${palette === this.live().palette}`)
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .align(Alignment.Start)
      .width('100%')
      Text(say(`palette_${this.live().palette}_origin`))
        .fontSize(Type.rowSub.size)
        .lineHeight(Type.rowSub.line)
        .fontColor(this.colors.textMuted)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: Space.md })
    Column() {
      RowDivider(false, ROW_TILE_INSET, this.colors.border)
      Row({ space: Space.md }) {
        RowTile({ icon: $r('sys.symbol.lightbulb') })
        Text($r('app.string.theme'))
          .fontSize(Type.rowTitle.size)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Segmented({
          values: THEME_MODES,
          labels: THEME_MODES.map((mode: string) => say(`theme_${mode}`)),
          picked: this.live().themeMode,
          onPick: (mode: string) => this.pickThemeMode(mode)
        })
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: ROW_PADDING, right: ROW_PADDING, top: Space.sm, bottom: Space.sm })
    }
    .width('100%')
    GroupFooter({ group: 'colors' })
  }

  build() {
    ListGroup({ title: say('appearance') }) {
      this.Rows()
    }
  }
}
