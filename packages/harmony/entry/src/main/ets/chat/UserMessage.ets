import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { ChatImageView } from '../common/ChatImageView';
import { ChatImage } from '../model/chat';
import { MessageBlock, QuotedPassage, messageBlocks, parseQuotes } from '../model/message-quotes';
import { PaletteColors } from '../model/palettes';
import { Session } from '../session/session';
import { UploadedFile } from '../model/uploaded-files';
import { FileCard } from '../common/FileCard';

// What the user said, as they said it (the Android app's UserMessage): its pictures and files, the passages
// of a reply it opens by quoting as cards (the desktop's quote form), and the rest in the bubble,
// where Markdown quote lines (a to-do handed over, say) are drawn as quotes and the rest stays as
// written.
@Component
export struct UserMessage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop text: string = '';
  @Prop images: ChatImage[] = [];
  // Files picked on the phone that it carries, shown by name rather than by their path in the text.
  @Prop files: UploadedFile[] = [];
  session: Session | null = null;

  private quotes(): QuotedPassage[] {
    return parseQuotes(this.text).quotes;
  }

  private blocks(): MessageBlock[] {
    return messageBlocks(parseQuotes(this.text).body);
  }

  build() {
    Column({ space: Space.xs }) {
      if (this.images.length > 0) {
        Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.End }) {
          ForEach(this.images, (picture: ChatImage) => {
            ChatImageView({ picture: picture, longSide: 120, session: this.session })
              .margin({ left: Space.xs, bottom: Space.xs })
          }, (picture: ChatImage) => picture.id)
        }
        .width('100%')
      }
      ForEach(this.files, (file: UploadedFile) => {
        FileCard({ name: file.name, bytes: file.size })
      }, (file: UploadedFile) => file.path)
      ForEach(this.quotes(), (quote: QuotedPassage) => {
        Column({ space: Space.xs }) {
          Text(quote.text)
            .fontSize(Type.meta.size)
            .lineHeight(Type.meta.line)
            .fontColor(this.colors.textMuted)
            .maxLines(4)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (quote.note.length > 0) {
            Text(quote.note)
              .fontSize(Type.rowSub.size + 1)
              .fontColor(this.colors.text)
          }
        }
        .alignItems(HorizontalAlign.Start)
        .constraintSize({ maxWidth: '86%' })
        .padding({ left: Space.md, right: Space.md, top: Space.sm, bottom: Space.sm })
        .borderRadius(Radius.sm)
        .border({ width: { left: 3 }, color: { left: this.colors.borderStrong } })
        .backgroundColor(this.colors.raised)
      }, (quote: QuotedPassage, index: number) => `${index}:${quote.text.length}:${quote.note.length}`)
      if (this.blocks().length > 0) {
        Column({ space: Space.sm }) {
          ForEach(this.blocks(), (block: MessageBlock) => {
            if (block.kind === 'quote') {
              Text(block.text)
                .fontSize(Type.rowSub.size + 1)
                .lineHeight(Type.rowTitle.line)
                .fontColor(this.colors.textMuted)
                .copyOption(CopyOptions.LocalDevice)
                .padding({ left: Space.sm })
                .border({ width: { left: 3 }, color: { left: this.colors.borderStrong } })
            } else {
              Text(block.text)
                .fontSize(Type.chatBody.size)
                .lineHeight(Type.chatBody.line)
                .fontColor(this.colors.text)
                .copyOption(CopyOptions.LocalDevice)
            }
          }, (block: MessageBlock, index: number) => `${index}:${block.kind}:${block.text.length}`)
        }
        .alignItems(HorizontalAlign.Start)
        .constraintSize({ maxWidth: '86%' })
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .borderRadius(Radius.group)
        .backgroundColor(this.colors.userBubble)
      }
    }
    .alignItems(HorizontalAlign.End)
    .width('100%')
  }
}
