import { PALETTE_KEY, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';

// The chat's title bar: the conversation's title, and under it where it runs, then how full its
// context is. A long place gives way; the context use always shows whole, in its warning colour as
// it fills (model/chat-text.ts, contextUse).
@Component
export struct ChatTitle {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop title: string = '';
  @Prop place: string = '';
  // '' for none.
  @Prop context: string = '';
  // quiet, warning or danger
  @Prop tone: string = 'quiet';

  private toneColor(): string {
    if (this.tone === 'danger') return this.colors.danger;
    return this.tone === 'warning' ? this.colors.waiting : this.colors.text3;
  }

  build() {
    Column({ space: 1 }) {
      Text(this.title)
        .fontSize(Type.navTitle.size)
        .lineHeight(Type.navTitle.line)
        .fontWeight(Type.navTitle.weight)
        .fontColor(this.colors.text)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Row() {
        Text(this.place)
          .fontSize(Type.meta.size)
          .lineHeight(Type.meta.line)
          .fontColor(this.colors.text3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1)
        if (this.context.length > 0) {
          Text(" · ")
            .fontSize(Type.meta.size)
            .lineHeight(Type.meta.line)
            .fontColor(this.colors.text3)
            .flexShrink(0)
          Text(this.context)
            .fontSize(Type.meta.size)
            .lineHeight(Type.meta.line)
            .fontColor(this.toneColor())
            .maxLines(1)
            .flexShrink(0)
        }
      }
      .width('100%')
    }
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.Center)
    .width('100%')
    .height('100%')
    // The bar lays a title out as wide as the whole bar though it starts after the back button
    // (56): without this its end, and the context use, run off the screen.
    .padding({ right: 72 })
    .accessibilityGroup(true)
  }
}
