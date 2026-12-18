import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { BACKDROPS, BACKDROP_FITS, BACKDROP_MODES, BackdropPainting, BackdropSettings, backdropPainting } from '../model/backdrops';
import { ListGroup, ROW_PADDING, RowTile } from '../common/ListGroup';
import { clearBackdrops, pickBackdrop } from '../platform/PhotoPicker';
import { GroupFooter, showSaved } from './LookPreview';

// 背景: nothing, one of the desktop's gradients or the user's picture behind the app, how strong
// and soft it shows, and how solid the cards over it stay.
@Component
export struct BackdropGroup {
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

  // A change to one background setting, kept and shown at once.
  private changeBackdrop(change: (settings: BackdropSettings) => void): void {
    const next: BackdropSettings = {
      mode: this.live().backdrop.mode, preset: this.live().backdrop.preset, opacity: this.live().backdrop.opacity,
      blur: this.live().backdrop.blur, surfaceOpacity: this.live().backdrop.surfaceOpacity, fit: this.live().backdrop.fit
    };
    change(next);
    this.live().setBackdrop(next);
    showSaved(this.context(), this.live());
  }

  private async choosePicture(): Promise<void> {
    const path = await pickBackdrop(this.context().filesDir);
    if (path === null) return;
    this.live().setBackdropImage(path);
    this.changeBackdrop((settings: BackdropSettings) => {
      settings.mode = 'image';
    });
  }

  private clearPicture(): void {
    clearBackdrops(this.context().filesDir, '');
    this.live().setBackdropImage('');
    this.changeBackdrop((settings: BackdropSettings) => {
      if (settings.mode === 'image') settings.mode = 'none';
    });
  }

  // A gradient as a small card, as the palette swatches: its light side and its dark side.
  @Builder
  BackdropSwatch(preset: string) {
    Row() {
      Column()
        .layoutWeight(1)
        .height('100%')
        .linearGradient({ angle: backdropPainting(preset, false).angle, colors: this.paintingStops(backdropPainting(preset, false)) })
      Column()
        .layoutWeight(1)
        .height('100%')
        .linearGradient({ angle: backdropPainting(preset, true).angle, colors: this.paintingStops(backdropPainting(preset, true)) })
    }
    .width(56)
    .height(36)
    .borderRadius(Radius.sm)
    .clip(true)
    .border({ width: 1, color: this.colors.border })
  }

  // The swatch's wash: the painting's spots over its base, as stops along its angle.
  private paintingStops(painting: BackdropPainting): Array<[ResourceColor, number]> {
    const out: Array<[ResourceColor, number]> = [];
    out.push([painting.spots.length > 0 ? painting.spots[0].color : painting.base[0], 0]);
    out.push([painting.base[1], 0.5]);
    out.push([painting.spots.length > 1 ? painting.spots[1].color : painting.base[2], 1]);
    return out;
  }

  // The background's strength settings, by name: opacity, blur or surface.
  private sliderValue(kind: string): number {
    const backdrop = this.live().backdrop;
    return kind === 'blur' ? backdrop.blur : kind === 'surface' ? backdrop.surfaceOpacity : backdrop.opacity;
  }

  private sliderShown(kind: string): string {
    return kind === 'blur' ? `${this.sliderValue(kind)} vp` : `${this.sliderValue(kind)}%`;
  }

  private slide(kind: string, value: number): void {
    this.changeBackdrop((settings: BackdropSettings) => {
      if (kind === 'blur') settings.blur = value;
      else if (kind === 'surface') settings.surfaceOpacity = value;
      else settings.opacity = value;
    });
  }

  // A slider row; it reads its value itself, since a builder's arguments are taken once.
  @Builder
  SliderRow(kind: string, title: string, low: number, high: number) {
    Column({ space: 2 }) {
      Row() {
        Text(title)
          .fontSize(15)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Text(this.sliderShown(kind))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
      .width('100%')
      Slider({ value: this.sliderValue(kind), min: low, max: high, step: 1 })
        .selectedColor(this.colors.primary)
        .trackColor(this.colors.raised)
        .blockColor(this.colors.primary)
        .width('100%')
        .accessibilityText(title)
        .onChange((next: number, mode: SliderChangeMode) => {
          if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) this.slide(kind, Math.round(next));
        })
    }
    .width('100%')
  }

  // A row of choices for a background setting, by name: mode or fit. It reads the current one
  // itself, since a builder's arguments are taken once.
  private choicePicked(kind: string): string {
    return kind === 'fit' ? this.live().backdrop.fit : this.live().backdrop.mode;
  }

  private choose(kind: string, value: string): void {
    if (kind === 'fit') {
      this.changeBackdrop((settings: BackdropSettings) => {
        settings.fit = value;
      });
      return;
    }
    if (value === 'image' && this.live().backdropImage.length === 0) {
      this.choosePicture();
      return;
    }
    this.changeBackdrop((settings: BackdropSettings) => {
      settings.mode = value;
    });
  }

  @Builder
  Choices(kind: string, values: string[]) {
    Row({ space: Space.sm }) {
      ForEach(values, (value: string) => {
        Text(say(`backdrop_${kind}_${value}`))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(value === this.choicePicked(kind) ? this.colors.selected : this.colors.text)
          .textAlign(TextAlign.Center)
          .layoutWeight(1)
          .padding({ top: Space.sm, bottom: Space.sm })
          .borderRadius(Radius.pill)
          .backgroundColor(value === this.choicePicked(kind) ? this.colors.accentSoft : this.colors.raised)
          .accessibilityDescription(value === this.choicePicked(kind) ? say('current') : '')
          .onClick(() => this.choose(kind, value))
      }, (value: string) => `${kind}:${value}:${value === this.choicePicked(kind)}`)
    }
    .width('100%')
  }

  @Builder
  Rows() {
    Column({ space: Space.md }) {
      Row({ space: Space.md }) {
        RowTile({ icon: $r('sys.symbol.picture') })
        Text($r('app.string.backdrop_mode_hint'))
          .fontSize(Type.rowSub.size)
          .lineHeight(Type.rowSub.line)
          .fontColor(this.colors.textMuted)
          .layoutWeight(1)
      }
      .width('100%')
      this.Choices('mode', BACKDROP_MODES)
      if (this.live().backdrop.mode === 'preset') {
        Scroll() {
          Row({ space: Space.md }) {
            ForEach(BACKDROPS, (preset: string) => {
              Column({ space: Space.xs }) {
                this.BackdropSwatch(preset)
                Text(say(`backdrop_${preset.replace('-', '_')}`))
                  .fontSize(12)
                  .fontWeight(preset === this.live().backdrop.preset ? FontWeight.Bold : FontWeight.Normal)
                  .fontColor(preset === this.live().backdrop.preset ? this.colors.accent : this.colors.textMuted)
              }
              .padding(Space.xs)
              .borderRadius(Radius.md)
              .border({ width: 1.5, color: preset === this.live().backdrop.preset ? this.colors.accent : Color.Transparent })
              .accessibilityGroup(true)
              .accessibilityText(`${say(`backdrop_${preset.replace('-', '_')}`)}：${say(`backdrop_${preset.replace('-', '_')}_origin`)}`)
              .accessibilityDescription(preset === this.live().backdrop.preset ? say('current') : '')
              .onClick(() => this.changeBackdrop((settings: BackdropSettings) => {
                settings.preset = preset;
              }))
            }, (preset: string) => `${preset}:${preset === this.live().backdrop.preset}`)
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%')
        Text(say(`backdrop_${this.live().backdrop.preset.replace('-', '_')}_origin`))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
      if (this.live().backdrop.mode === 'image') {
        Row({ space: Space.sm }) {
          Text($r('app.string.backdrop_replace'))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.accent)
            .padding({ left: Space.md, right: Space.md, top: Space.sm, bottom: Space.sm })
            .borderRadius(Radius.pill)
            .backgroundColor(this.colors.accentSoft)
            .onClick(() => this.choosePicture())
          Text($r('app.string.backdrop_clear'))
            .fontSize(14)
            .fontColor(this.colors.danger)
            .padding({ left: Space.md, right: Space.md, top: Space.sm, bottom: Space.sm })
            .onClick(() => this.clearPicture())
        }
        Column({ space: Space.xs }) {
          Text($r('app.string.backdrop_fit'))
            .fontSize(15)
            .fontColor(this.colors.text)
          this.Choices('fit', BACKDROP_FITS)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
      }
      if (this.live().backdrop.mode !== 'none') {
        this.SliderRow('opacity', say('backdrop_opacity'), 5, 100)
        this.SliderRow('blur', say('backdrop_blur'), 0, 30)
        this.SliderRow('surface', say('backdrop_surface'), 30, 95)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: Space.md })
    GroupFooter({ group: 'backdrop' })
  }

  build() {
    ListGroup({ title: say('backdrop') }) {
      this.Rows()
    }
  }
}
