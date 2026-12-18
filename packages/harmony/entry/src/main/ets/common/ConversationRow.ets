import { Conversation, ago } from '../model/conversation';
import { conversationStatus, elapsed, opensToAnswer, quickAnswer, requestIsCommand, requestText, stateWord, turnStart } from '../model/conversation-rows';
import { say } from '../model/words';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { MOTION_KEY } from './Motion';
import { PaletteColors } from '../model/palettes';
import { RowDivider } from './ListGroup';
import { StatusGlyph, conversationStatusColor } from './StatusGlyph';
import { SmallButton } from './Ui';
import { FaceTile } from './AgentFace';
import { plainSnippet } from '../model/search-snippet';
import { tap } from '../platform/Haptics';

// One conversation in the list, read in three lines as the Android app's conversation-row.tsx: the
// status mark, the title and its time (or the running turn's timer); the state word and a preview;
// the agent and project. A plain approval adds what it runs and deny / allow under them.

// Where a row's text starts: its padding and the status column.
export const ROW_STATUS_INSET = 12 + 24 + 4;

@Component
export struct ConversationRow {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) @Watch('breathe') motion: boolean = true;
  @Prop @Watch('breathe') conversation: Conversation | null = null;
  @Prop first: boolean = false;
  // The timer and the turning ring move only while the list is shown.
  @Prop ticking: boolean = true;
  @Prop now: number = Date.now();
  @Prop operates: boolean = false;
  // How many characters of a command the line under the row shows (conversation-rows.ts).
  @Prop room: number = 0;
  // 'allow' or 'deny' while that answer is on its way, '' otherwise.
  @Prop busy: string = '';
  // The third line after the agent's mark: where it works, or who it waits for (waitingContext).
  @Prop context: string = '';
  // The saved agent it runs as, whose face stands for the mark: '' for an agent called as it is.
  @Prop faceId: string = '';
  @Prop mascot: string = '';
  @Prop faceColor: string = '';
  // A search hit in its chat's text, shown in place of the preview; '' for none.
  @Prop snippet: string = '';
  // Where the row may be archived or deleted: a long press opens its actions.
  @Prop holdable: boolean = false;
  onOpen: () => void = () => {};
  onHold: () => void = () => {};
  onAnswer: (decision: string) => void = () => {};
  // What waits on the user breathes in the list (DESIGN.md): a slow tint, still with motion off.
  @State private breath: number = 0;

  private status(): string {
    return this.conversation !== null ? conversationStatus(this.conversation) : 'idle';
  }

  breathe(): void {
    if (this.status() !== 'waiting' || !this.motion) {
      this.getUIContext().animateTo({ duration: 0 }, () => {
        this.breath = 0;
      });
      return;
    }
    this.breath = 0;
    this.getUIContext().animateTo({ duration: 2400, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate }, () => {
      this.breath = 1;
    });
  }

  private title(): string {
    return this.conversation !== null && this.conversation.title.length > 0 ? this.conversation.title : say('untitled');
  }

  private preview(): string {
    const conversation = this.conversation;
    if (conversation === null) return '';
    const status = this.status();
    if (status === 'waiting') return requestText(conversation);
    if (this.snippet.length > 0) return plainSnippet(this.snippet);
    if (status === 'running') return conversation.doing ?? '';
    if (status === 'failed' && conversation.lastExitCode !== null && conversation.lastExitCode !== 0) return say('exited_with', conversation.lastExitCode);
    return '';
  }

  // The state word, in the user's words.
  private word(): string {
    const word = this.conversation !== null ? stateWord(this.conversation) : '';
    if (word === 'approval') return say('needs_approval');
    if (word === 'question') return say('asks_you');
    if (word === 'working') return say('state_working');
    if (word === 'done') return say('state_done');
    if (word === 'failed') return say('state_failed');
    return '';
  }

  private started(): number | null {
    return this.conversation !== null ? turnStart(this.conversation) : null;
  }

  private quick(): boolean {
    return this.conversation !== null && this.status() === 'waiting' && quickAnswer(this.conversation.request, this.operates, this.room);
  }

  // 回答 for a question, 查看 for an approval too long to answer here.
  private openWord(): string {
    const conversation = this.conversation;
    if (conversation === null || this.status() !== 'waiting' || !this.operates) return '';
    if (conversation.request !== null && conversation.request.kind === 'question') return say('answer');
    return opensToAnswer(conversation.request, this.operates, this.room) ? say('view_request') : '';
  }

  build() {
    Column() {
      RowDivider(this.first, ROW_STATUS_INSET, this.colors.border)
      Row({ space: 4 }) {
        Column() {
          StatusGlyph({ status: this.status(), animate: this.ticking })
        }
        .width(24)
        .height(20)
        .justifyContent(FlexAlign.Center)
        Column({ space: 2 }) {
          Row({ space: Space.sm }) {
            Text(this.title())
              .fontSize(Type.rowTitle.size)
              .lineHeight(Type.rowTitle.line)
              .fontWeight(this.status() === 'waiting' ? 600 : Type.rowTitle.weight)
              .fontColor(this.colors.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            Text(this.started() !== null ? elapsed(this.now - this.started()!) : ago(this.conversation !== null ? this.conversation.updatedAt : 0, this.now))
              .fontSize(Type.meta.size)
              .lineHeight(Type.meta.line)
              .fontColor(this.started() !== null ? this.colors.running : this.colors.text3)
          }
          .width('100%')
          if (this.word().length > 0 || this.preview().length > 0) {
            Text() {
              if (this.word().length > 0) {
                Span(this.word())
                  .fontWeight(600)
                  .fontColor(conversationStatusColor(this.colors, this.status()))
              }
              if (this.word().length > 0 && this.preview().length > 0) {
                Span(' · ')
              }
              Span(this.preview())
            }
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
            .maxLines(this.snippet.length > 0 && this.status() !== 'waiting' ? 2 : 1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          }
          Row({ space: 6 }) {
            FaceTile({ agent: this.conversation !== null ? this.conversation.agent : '', faceId: this.faceId, mascot: this.mascot, color: this.faceColor })
            Text(this.context)
              .fontSize(Type.meta.size)
              .lineHeight(Type.meta.line)
              .fontColor(this.colors.text3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            if (this.openWord().length > 0) {
              Text(this.openWord())
                .fontSize(Type.rowSub.size)
                .fontWeight(600)
                .fontColor(this.colors.accent)
                .padding({ left: Space.sm })
                .onClick(() => {
                  tap();
                  this.onOpen();
                })
            }
          }
          .width('100%')
          if (this.quick()) {
            Row({ space: 6 }) {
              Text(this.conversation !== null ? requestText(this.conversation) : '')
                .fontSize(this.conversation !== null && requestIsCommand(this.conversation) ? 12 : Type.rowSub.size)
                .fontFamily(this.conversation !== null && requestIsCommand(this.conversation) ? 'monospace' : undefined)
                .fontColor(this.colors.text)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .height(32)
                .padding({ left: 10, right: 10 })
                .borderRadius(Radius.tile)
                .backgroundColor(this.colors.raised)
                .layoutWeight(1)
              SmallButton({ label: say('deny'), busy: this.busy === 'deny', disabled: this.busy.length > 0, onTap: () => this.onAnswer('deny') })
              SmallButton({ label: say('allow'), primary: true, busy: this.busy === 'allow', disabled: this.busy.length > 0, onTap: () => this.onAnswer('allow') })
            }
            .width('100%')
            .margin({ top: 6, bottom: 1 })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
      .constraintSize({ minHeight: 52 })
      .padding({ left: 12, right: 14, top: 7, bottom: 7 })
    }
    .width('100%')
    // The waiting tint deepens and fades behind the row, its strength the breath's.
    .background(this.Breath(), { align: Alignment.Center })
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .accessibilityText([this.title(), this.word(), this.preview()].filter((part: string) => part.length > 0).join(' · '))
    .onClick(() => {
      tap();
      this.onOpen();
    })
    // Bound always, acting only where the row has actions: a long press opens nothing otherwise.
    .gesture(LongPressGesture({ repeat: false }).onAction(() => {
      if (!this.holdable) return;
      tap();
      this.onHold();
    }))
    .onAppear(() => this.breathe())
  }

  @Builder
  Breath() {
    Column()
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors.waitingSoft)
      .opacity(this.status() === 'waiting' && this.motion ? this.breath : 0)
      .hitTestBehavior(HitTestMode.Transparent)
  }
}
