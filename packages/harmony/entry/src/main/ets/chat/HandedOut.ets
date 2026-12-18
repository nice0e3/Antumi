import { common } from '@kit.AbilityKit';
import { ChatItem, approvalTool, openRequest } from '../model/chat';
import { AskedQuestion, TaskCall, Waiter, openCallerQuestions, resultSummary, waiterText, waitersOf } from '../model/handed-out';
import { DeliveredResult, agentResultCallIds, deliveredResults, deliveredStateName } from '../model/delegation-delivery';
import { PaletteColors } from '../model/palettes';
import { say } from '../model/words';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { dockIn } from '../common/Motion';
import { SmallButton } from '../common/Ui';
import { MarkdownView } from '../common/MarkdownView';
import { StatusGlyph } from '../common/StatusGlyph';
import { sessionFor } from '../common/SessionPage';
import { Session } from '../session/session';
import { confirmTap, tap } from '../platform/Haptics';
import { KEYBOARD_KEY, WINDOW_KEY } from '../platform/Keyboard';
import { ApprovalCard, QuestionCard } from './RequestCards';

// What a conversation handed out, as its chat answers for it in place (the Android app's
// handed-out.tsx, docs/MOBILE.md): over the composer, the tasks back for review, the members and
// tasks whose own conversation waits on the user, and the questions they asked it; in the stream,
// the message that handed it those questions and the one that brought results back.

function session(context: UIContext): Session {
  return sessionFor(context.getHostContext() as common.UIAbilityContext);
}

// A slim card over the composer, quieter than a request's.
@Extend(Column)
function handedOutCard(colors: PaletteColors) {
  .width('100%')
  .padding(Space.md)
  .borderRadius(Radius.group)
  .border({ width: 0.5, color: colors.border })
  .backgroundColor(colors.surface)
}

// Members and tasks waiting on the user, above the composer: the first answered right here with its
// own conversation's request, the others a tap away from taking its place.
@Component
export struct WaiterDock {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop version: number = 0;
  callerId: string = '';
  // The waiter picked from the others' lines; '' for the first.
  @State picked: string = '';
  onOpen: (id: string) => void = () => {};
  onUnfold: () => void = () => {};

  private waiters(): Waiter[] {
    if (this.version < 0) return [];
    const live = session(this.getUIContext());
    return waitersOf(this.callerId, live.conversations, live.agentCallsOf(this.callerId), live.taskCallsOf(this.callerId));
  }

  private shown(): Waiter | null {
    const waiters = this.waiters();
    return waiters.find((each: Waiter) => each.conversation.id === this.picked) ?? (waiters.length > 0 ? waiters[0] : null);
  }

  build() {
    if (this.shown() !== null) {
      Column({ space: Space.xs }) {
        ForEach(this.waiters().filter((each: Waiter) => each.conversation.id !== this.shown()!.conversation.id), (waiter: Waiter) => {
          Row({ space: 6 }) {
            StatusGlyph({ status: 'waiting', side: 12 })
            Text(waiterText(waiter))
              .fontSize(Type.rowSub.size)
              .fontColor(this.colors.waiting)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([this.colors.text3])
          }
          .width('100%')
          .padding({ left: Space.sm, right: Space.sm })
          .constraintSize({ minHeight: 32 })
          .accessibilityGroup(true)
          .onClick(() => {
            tap();
            this.picked = waiter.conversation.id;
          })
        }, (waiter: Waiter) => waiter.conversation.id)
        // One per waiter: a new one starts with nothing picked and is watched while it shows.
        ForEach([this.shown()!.conversation.id], (id: string) => {
          WaiterRequest({ version: this.version, conversationId: id, line: waiterText(this.shown()!), onOpen: () => this.onOpen(id), onUnfold: () => this.onUnfold() })
        }, (id: string) => id)
      }
      .width('100%')
      .transition(dockIn())
    }
  }
}

// One waiter's request, read from its own chat while it is shown here.
@Component
struct WaiterRequest {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop version: number = 0;
  @Prop line: string = '';
  conversationId: string = '';
  onOpen: () => void = () => {};
  onUnfold: () => void = () => {};

  aboutToAppear(): void {
    session(this.getUIContext()).watch(this.conversationId);
  }

  aboutToDisappear(): void {
    session(this.getUIContext()).unwatch(this.conversationId);
  }

  private live(): Session {
    return session(this.getUIContext());
  }

  private request(): ChatItem | null {
    return this.version < 0 ? null : openRequest(this.live().chatItems(this.conversationId));
  }

  private requestId(): string {
    const request = this.request();
    if (request === null) return '';
    return request.approval !== null ? request.approval.requestId : request.question !== null ? request.question.requestId : '';
  }

  private command(): string {
    const request = this.request();
    if (request === null) return '';
    const tool = approvalTool(this.live().chatItems(this.conversationId), request);
    return tool !== null && tool.input !== null ? tool.input : '';
  }

  private roots(): string[] {
    const conversation = this.live().conversations.get(this.conversationId);
    return conversation !== undefined ? conversation.projectPaths : [];
  }

  private agent(): string {
    const conversation = this.live().conversations.get(this.conversationId);
    return conversation !== undefined ? conversation.agent : '';
  }

  build() {
    Column({ space: Space.xs }) {
      Row({ space: Space.sm }) {
        StatusGlyph({ status: 'waiting', side: 12 })
        Text(this.line)
          .fontSize(Type.rowSub.size)
          .fontWeight(600)
          .fontColor(this.colors.waiting)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text($r('app.string.open_conversation'))
          .fontSize(Type.meta.size)
          .fontWeight(600)
          .fontColor(this.colors.accent)
          .padding({ top: Space.xs, bottom: Space.xs })
          .onClick(() => {
            tap();
            this.onOpen();
          })
      }
      .width('100%')
      .padding({ left: Space.sm, right: Space.sm })
      if (this.request() !== null && this.request()!.approval !== null) {
        ForEach([this.requestId()], (id: string) => {
          ApprovalCard({
            item: this.request()!, command: this.command(), roots: this.roots(), agent: this.agent(), operate: this.live().canOperate(),
            viewOnly: this.live().access() === 'view', conversationId: this.conversationId, onUnfold: () => this.onUnfold()
          })
        }, (id: string) => id)
      } else if (this.request() !== null && this.request()!.question !== null) {
        ForEach([this.requestId()], (id: string) => {
          QuestionCard({
            item: this.request()!, operate: this.live().canOperate(), viewOnly: this.live().access() === 'view', conversationId: this.conversationId,
            onUnfold: () => this.onUnfold()
          })
        }, (id: string) => id)
      } else {
        Text('…')
          .fontSize(Type.rowSub.size)
          .fontColor(this.colors.textMuted)
          .padding({ left: Space.lg, bottom: Space.sm })
      }
    }
    .width('100%')
  }
}

// What its members and tasks ask it, above the composer, answered there in its place: the same
// question is in the stream as a row, but a list that moves under a finger can miss a tap. Only on a
// phone that operates; its height is its content's up to a share of the window, scrolling past that.
@Component
export struct CallerQuestions {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(KEYBOARD_KEY) keyboard: number = 0;
  @StorageProp(WINDOW_KEY) windowHeight: number = 0;
  @Prop version: number = 0;
  callerId: string = '';

  private questions(): AskedQuestion[] {
    if (this.version < 0) return [];
    const live = session(this.getUIContext());
    if (!live.canOperate()) return [];
    return openCallerQuestions(live.agentCallsOf(this.callerId), live.taskCallsOf(this.callerId));
  }

  private maxHeight(): number {
    const share = this.keyboard > 0 ? 0.3 : 0.45;
    return this.windowHeight > 0 ? Math.round(this.windowHeight * share) : 320;
  }

  build() {
    if (this.questions().length > 0) {
      Scroll() {
        Column({ space: Space.md }) {
          ForEach(this.questions(), (asked: AskedQuestion) => {
            Column({ space: Space.xs }) {
              Row({ space: 6 }) {
                StatusGlyph({ status: 'waiting', side: 12 })
                Text(say('waiter_question', asked.name))
                  .fontSize(Type.rowSub.size)
                  .fontWeight(600)
                  .fontColor(this.colors.waiting)
                  .layoutWeight(1)
              }
              .width('100%')
              Text(asked.text)
                .fontSize(Type.rowSub.size + 1)
                .lineHeight(Type.rowTitle.line)
                .fontColor(this.colors.text)
                .copyOption(CopyOptions.LocalDevice)
                .width('100%')
              AnswerInPlace({ asked: asked })
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
          }, (asked: AskedQuestion) => `${asked.callId}:${asked.openId}`)
        }
        .width('100%')
        .padding(Space.md)
      }
      .width('100%')
      .constraintSize({ maxHeight: this.maxHeight() })
      .flexShrink(0)
      .scrollBar(BarState.Off)
      .align(Alignment.Top)
      .borderRadius(Radius.group)
      .border({ width: 0.5, color: this.colors.border })
      .backgroundColor(this.colors.surface)
      .transition(dockIn())
    }
  }
}

// An answer the user gives in the caller's place: one of the options asked with, or their own words.
@Component
struct AnswerInPlace {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop asked: AskedQuestion;
  @State answer: string = '';
  @State busy: boolean = false;

  private async send(text: string): Promise<void> {
    if (this.busy || text.trim().length === 0) return;
    confirmTap();
    this.busy = true;
    const sent = await session(this.getUIContext()).replyToCaller(this.asked.parentId, this.asked.callId, this.asked.openId, text.trim());
    this.busy = false;
    if (sent) this.answer = '';
  }

  build() {
    Column({ space: Space.sm }) {
      if (this.asked.options.length > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.asked.options, (option: string) => {
            Text(option)
              .fontSize(Type.meta.size + 1)
              .fontWeight(600)
              .fontColor(this.colors.text)
              .padding({ left: Space.md, right: Space.md, top: 7, bottom: 7 })
              .margin({ right: Space.sm, bottom: Space.sm })
              .borderRadius(Radius.pill)
              .backgroundColor(this.colors.raised)
              .enabled(!this.busy)
              .onClick(() => {
                this.send(option);
              })
          }, (option: string) => option)
        }
        .width('100%')
      }
      TextArea({ text: this.answer, placeholder: $r('app.string.answer_in_place') })
        .fontSize(Type.rowSub.size + 1)
        .fontColor(this.colors.text)
        .placeholderColor(this.colors.text3)
        .backgroundColor(this.colors.raised)
        .borderRadius(Radius.control)
        .constraintSize({ minHeight: 40, maxHeight: 120 })
        .maxLength(4000)
        .enabled(!this.busy)
        .accessibilityText(`${this.asked.text} · ${say('answer')}`)
        .onChange((value: string) => {
          this.answer = value;
        })
      Row() {
        SmallButton({ label: say('answer'), primary: true, busy: this.busy, disabled: this.answer.trim().length === 0, onTap: () => {
          this.send(this.answer);
        } })
      }
      .width('100%')
      .justifyContent(FlexAlign.End)
    }
    .width('100%')
    .padding({ top: Space.xs })
  }
}

// A task it handed out that came back: accepted here, or sent back with a word that goes to the
// task's own conversation. Its agent cannot accept it; the task's own rules say whether the user can.
@Component
export struct TaskReviewCard {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop call: TaskCall;
  @Prop acceptable: boolean = false;
  @Prop operate: boolean = false;
  @Prop viewOnly: boolean = false;
  onOpenTask: (taskId: string) => void = () => {};
  @State sending: boolean = false;
  @State word: string = '';
  // accept or send while it is on its way; '' for neither.
  @State busy: string = '';

  private async accept(): Promise<void> {
    confirmTap();
    this.busy = 'accept';
    await session(this.getUIContext()).finishTask(this.call.taskId);
    this.busy = '';
  }

  private async sendBack(): Promise<void> {
    const text = this.word.trim();
    if (text.length === 0) return;
    confirmTap();
    this.busy = 'send';
    const sent = await session(this.getUIContext()).sendTaskBack(this.call.parentId, this.call.id, text);
    this.busy = '';
    if (sent) {
      this.word = '';
      this.sending = false;
    }
  }

  build() {
    Column({ space: Space.sm }) {
      Row({ space: 6 }) {
        SymbolGlyph($r('sys.symbol.checkmark_square_on_square'))
          .fontSize(14)
          .fontColor([this.colors.waiting])
        Text(say('review_back', this.call.name))
          .fontSize(Type.sectionLabel.size)
          .lineHeight(Type.sectionLabel.line)
          .fontWeight(Type.sectionLabel.weight)
          .fontColor(this.colors.waiting)
          .maxLines(2)
          .layoutWeight(1)
        Text($r('app.string.open_task'))
          .fontSize(Type.meta.size)
          .fontWeight(600)
          .fontColor(this.colors.accent)
          .padding({ top: Space.xs, bottom: Space.xs })
          .onClick(() => {
            tap();
            this.onOpenTask(this.call.taskId);
          })
      }
      .width('100%')
      Text(this.call.title)
        .fontSize(Type.rowTitle.size)
        .lineHeight(Type.rowTitle.line)
        .fontWeight(Type.rowTitle.weight)
        .fontColor(this.colors.text)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')
      if (resultSummary(this.call.result).length > 0) {
        Text(resultSummary(this.call.result))
          .fontSize(Type.rowSub.size)
          .lineHeight(Type.rowSub.line)
          .fontColor(this.colors.textMuted)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
      if (!this.operate) {
        if (this.viewOnly) {
          Text($r('app.string.view_only'))
            .fontSize(Type.meta.size)
            .fontColor(this.colors.textMuted)
            .width('100%')
        }
      } else if (this.sending) {
        TextArea({ text: this.word, placeholder: $r('app.string.send_back_placeholder') })
          .fontSize(Type.rowSub.size + 1)
          .fontColor(this.colors.text)
          .placeholderColor(this.colors.text3)
          .backgroundColor(this.colors.raised)
          .borderRadius(Radius.control)
          .constraintSize({ minHeight: 40, maxHeight: 120 })
          .maxLength(4000)
          .defaultFocus(true)
          .enabled(this.busy === '')
          .accessibilityText($r('app.string.send_back'))
          .onChange((value: string) => {
            this.word = value;
          })
        Row({ space: Space.sm }) {
          SmallButton({ label: say('back'), disabled: this.busy !== '', onTap: () => {
            this.sending = false;
            this.word = '';
          } })
          SmallButton({ label: say('send_back'), primary: true, busy: this.busy === 'send', disabled: this.word.trim().length === 0, onTap: () => {
            this.sendBack();
          } })
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
      } else {
        Row({ space: Space.sm }) {
          SmallButton({ label: say('send_back'), disabled: this.busy !== '', onTap: () => {
            this.sending = true;
          } })
          SmallButton({ label: say('accept'), primary: true, busy: this.busy === 'accept', disabled: !this.acceptable || this.busy === 'send', onTap: () => {
            this.accept();
          } })
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
      }
    }
    .handedOutCard(this.colors)
    .transition(dockIn())
  }
}

// The message that handed the conversation its members' or tasks' questions, as one row like the
// results': who asks what, and for the one still open, where to answer it. Open by itself while one
// waits.
@Component
export struct DelegationQuestions {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop asked: AskedQuestion[] = [];
  @Prop operate: boolean = false;
  // null until the user opens or closes it.
  @State opened: boolean | null = null;

  private waiting(): boolean {
    return this.asked.some((each: AskedQuestion) => each.openId.length > 0);
  }

  private expanded(): boolean {
    return this.opened ?? this.waiting();
  }

  build() {
    Column({ space: Space.sm }) {
      Row({ space: Space.sm }) {
        SymbolGlyph($r('sys.symbol.person_2'))
          .fontSize(15)
          .fontColor([this.waiting() ? this.colors.waiting : this.colors.textMuted])
        Text(this.asked.length > 1 ? say('questions_received_many', this.asked.length) : say('questions_received'))
          .fontSize(Type.rowSub.size + 1)
          .fontWeight(600)
          .fontColor(this.colors.text)
          .maxLines(1)
          .flexShrink(0)
        Text(this.asked.map((each: AskedQuestion) => each.name).join(' · '))
          .fontSize(Type.meta.size)
          .fontColor(this.colors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        SymbolGlyph(this.expanded() ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([this.colors.textMuted])
      }
      .width('100%')
      .constraintSize({ minHeight: 36 })
      .accessibilityGroup(true)
      .accessibilityDescription(this.expanded() ? $r('app.string.collapse') : $r('app.string.expand'))
      .onClick(() => {
        this.opened = !this.expanded();
      })
      if (this.expanded()) {
        ForEach(this.asked, (each: AskedQuestion) => {
          Column({ space: Space.xs }) {
            Text(each.openId.length > 0 ? each.name : `${each.name} · ${say('resolution_answered')}`)
              .fontSize(Type.meta.size)
              .fontWeight(600)
              .fontColor(this.colors.textMuted)
            Text(each.text)
              .fontSize(Type.rowSub.size + 1)
              .lineHeight(Type.rowTitle.line)
              .fontColor(this.colors.text)
              .copyOption(CopyOptions.LocalDevice)
            if (each.openId.length > 0 && this.operate) {
              Text($r('app.string.answer_below'))
                .fontSize(Type.meta.size)
                .fontColor(this.colors.waiting)
            }
          }
          .alignItems(HorizontalAlign.Start)
          .width('100%')
        }, (each: AskedQuestion) => `${each.callId}:${each.openId}`)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: Space.md, right: Space.md, top: 2, bottom: this.expanded() ? Space.sm : 2 })
    .borderRadius(Radius.group)
    .border({ width: 0.5, color: this.waiting() ? this.colors.waiting : this.colors.border })
  }
}

// What delegated agents sent back, folded to one line: each one's name, how it ended and its report.
@Component
export struct DelegationResults {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop item: ChatItem;
  @State opened: boolean = false;

  private results(): DeliveredResult[] {
    return deliveredResults(this.item.text);
  }

  private count(): number {
    return agentResultCallIds(this.item).length;
  }

  build() {
    Column({ space: Space.sm }) {
      Row({ space: Space.sm }) {
        SymbolGlyph($r('sys.symbol.person_2'))
          .fontSize(15)
          .fontColor([this.colors.text3])
        Text(this.count() > 1 ? say('delegations_received', this.count()) : say('delegation_received'))
          .fontSize(Type.rowSub.size + 1)
          .fontColor(this.colors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        SymbolGlyph(this.opened ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([this.colors.text3])
      }
      .width('100%')
      .constraintSize({ minHeight: 32 })
      .accessibilityGroup(true)
      .accessibilityDescription(this.opened ? $r('app.string.collapse') : $r('app.string.expand'))
      .onClick(() => {
        this.opened = !this.opened;
      })
      if (this.opened) {
        if (this.results().length === 0) {
          MarkdownView({ text: this.item.text })
        } else {
          ForEach(this.results(), (result: DeliveredResult) => {
            Column({ space: Space.xs }) {
              Text(`${result.name} · ${deliveredStateName(result.state)}`)
                .fontSize(Type.meta.size)
                .fontWeight(600)
                .fontColor(this.colors.textMuted)
              if (result.result !== null || result.error !== null) {
                MarkdownView({ text: result.result ?? result.error ?? '' })
              }
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
          }, (result: DeliveredResult) => result.callId)
        }
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }
}
