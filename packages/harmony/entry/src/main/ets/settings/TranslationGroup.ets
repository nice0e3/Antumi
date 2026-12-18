import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { TRANSLATE_LANGUAGES, languageName } from '../model/translation';
import { ListGroup, ROW_PADDING, ROW_TILE_INSET, RowDivider, RowTile, SwitchRow } from '../common/ListGroup';

// 翻译: the language replies are translated into, and whether that happens on its own.
@Component
export struct TranslationGroup {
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

  private footer(): string {
    if (this.live().computer() === null || this.live().translateSupported()) return '';
    return this.live().canOperate() ? say('translate_unsupported') : say('translate_view_only');
  }

  @Builder
  Rows() {
    Column({ space: Space.sm }) {
      Row({ space: Space.md }) {
        RowTile({ icon: $r('sys.symbol.translate') })
        Text($r('app.string.translate_to'))
          .fontSize(Type.rowTitle.size)
          .fontColor(this.colors.text)
          .layoutWeight(1)
      }
      .width('100%')
      Scroll() {
        Row({ space: Space.sm }) {
          ForEach(TRANSLATE_LANGUAGES, (language: string) => {
            Text(languageName(language))
              .fontSize(13)
              .fontWeight(500)
              .fontColor(language === this.live().translateTo ? this.colors.primaryText : this.colors.text)
              .height(32)
              .padding({ left: 11, right: 11 })
              .borderRadius(Radius.pill)
              .backgroundColor(language === this.live().translateTo ? this.colors.primary : this.colors.raised)
              .accessibilityDescription(language === this.live().translateTo ? say('current') : '')
              .onClick(() => this.live().setTranslateTo(language))
          }, (language: string) => `${language}:${language === this.live().translateTo}`)
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .align(Alignment.Start)
      .width('100%')
      Text($r('app.string.translate_to_hint'))
        .fontSize(Type.rowSub.size)
        .lineHeight(Type.rowSub.line)
        .fontColor(this.colors.textMuted)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: Space.md })
    SwitchRow({
      icon: $r('sys.symbol.translate_square'),
      title: say('auto_translate'),
      subtitle: say('auto_translate_hint'),
      isOn: this.live().autoTranslate,
      onChange: (on: boolean) => this.live().setAutoTranslate(on)
    })
  }

  build() {
    ListGroup({ title: say('translation'), footer: this.footer() }) {
      this.Rows()
    }
  }
}
