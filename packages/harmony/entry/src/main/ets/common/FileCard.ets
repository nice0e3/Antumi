import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { fileSizeLabel } from '../model/uploaded-files';
import { say } from '../model/words';
import { SheetChoice } from './Sheet';

// A file other than a picture, as the Android app's ChatFileCard: its name and size beside a
// document mark. removable: attached to a message not sent yet, with a remove at its corner.
@Component
export struct FileCard {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop name: string = '';
  @Prop bytes: number = 0;
  @Prop cardWidth: number = 220;
  @Prop removable: boolean = false;
  onRemove: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.TopEnd }) {
      Row({ space: Space.sm }) {
        Column() {
          SymbolGlyph($r('sys.symbol.doc_plaintext'))
            .fontSize(16)
            .fontColor([this.colors.textMuted])
        }
        .width(32)
        .height(32)
        .justifyContent(FlexAlign.Center)
        .borderRadius(Radius.sm)
        .backgroundColor(this.colors.surface)
        Column({ space: 2 }) {
          Text(this.name)
            .fontSize(Type.rowSub.size + 1)
            .fontColor(this.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.bytes >= 0 ? fileSizeLabel(this.bytes) : '')
            .fontSize(Type.meta.size)
            .fontColor(this.colors.textMuted)
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width(this.cardWidth)
      .padding(Space.sm)
      .borderRadius(Radius.md)
      .border({ width: 0.5, color: this.colors.border })
      .backgroundColor(this.colors.raised)
      .accessibilityGroup(true)
      .accessibilityText(this.bytes >= 0 ? `${this.name} ${fileSizeLabel(this.bytes)}` : this.name)
      if (this.removable) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(10)
            .fontColor([this.colors.bg])
        }
        .width(20)
        .height(20)
        .margin({ top: -5, right: -5 })
        .backgroundColor(this.colors.text)
        .accessibilityText($r('app.string.remove_file'))
        .onClick(() => this.onRemove())
      }
    }
  }
}

// What the ＋ of a composer offers where the computer takes files: pictures or any file.
export function attachmentChoices(): SheetChoice[] {
  return [
    { value: 'photos', label: say('photos'), detail: say('photos_hint') },
    { value: 'files', label: say('files'), detail: say('files_hint') }
  ];
}
