import { PALETTE_KEY, Space, Type, currentColors } from '../common/Theme';
import { Queued } from '../model/chat';
import { PaletteColors } from '../model/palettes';
import { Session } from '../session/session';
import { confirmTap, tap } from '../platform/Haptics';

// Messages waiting for the turn to end, in a slim card tucked against the composer's top edge: one
// held back can be sent now, one queued can go into the running turn where the agent takes that
// (立刻插入), and any can be taken back.
@Component
export struct QueuedMessages {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop queue: Queued[] = [];
  @Prop canInsert: boolean = false;
  conversationId: string = '';
  session: Session | null = null;

  build() {
    Column() {
    Scroll() {
      Column({ space: 6 }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.clock'))
            .fontSize(13)
            .fontColor([this.colors.textMuted])
          Text($r('app.string.queued_messages', this.queue.length))
            .fontSize(Type.meta.size)
            .lineHeight(Type.meta.line)
            .fontColor(this.colors.textMuted)
            .layoutWeight(1)
        }
        .width('100%')
        ForEach(this.queue, (entry: Queued) => {
          Row({ space: Space.md }) {
            Text(entry.text)
              .fontSize(Type.rowSub.size)
              .lineHeight(Type.rowSub.line)
              .fontColor(this.colors.text)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            if (entry.held) {
              Text($r('app.string.send_now'))
                .fontSize(Type.meta.size)
                .fontWeight(600)
                .fontColor(this.colors.accent)
                .onClick(() => {
                  confirmTap();
                  if (this.session !== null) this.session.releaseQueued(this.conversationId, entry.ref);
                })
            } else if (this.canInsert) {
              Text($r('app.string.insert_now'))
                .fontSize(Type.meta.size)
                .fontWeight(600)
                .fontColor(this.colors.accent)
                .accessibilityDescription($r('app.string.insert_now_hint'))
                .onClick(() => {
                  confirmTap();
                  if (this.session !== null) this.session.insertQueued(this.conversationId, entry.ref);
                })
            }
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.xmark'))
                .fontSize(12)
                .fontColor([this.colors.textMuted])
            }
            .width(24)
            .height(24)
            .backgroundColor(Color.Transparent)
            .accessibilityText($r('app.string.cancel'))
            .onClick(() => {
              tap();
              if (this.session !== null) this.session.cancelQueued(this.conversationId, entry.ref);
            })
          }
          .width('100%')
        }, (entry: Queued) => `${entry.ref}:${entry.held}:${this.canInsert}`)
      }
      .width('100%')
      .padding({ left: Space.md, right: Space.md, top: 7, bottom: Space.sm })
    }
    .width('100%')
    .constraintSize({ maxHeight: 160 })
    .scrollBar(BarState.Off)
    .align(Alignment.Top)
    .borderRadius({ topLeft: 14, topRight: 14 })
    .backgroundColor(this.colors.raised)
    }
    .width('100%')
    // Inset from the composer's edges (the dock's own margin is Space.md), as a tab on its top.
    .padding({ left: 28 - Space.md, right: 28 - Space.md })
  }
}
