import { LengthMetrics } from '@kit.ArkUI';
import { common } from '@kit.AbilityKit';
import { ChatItem, QuestionEntry, QuestionOption } from '../model/chat';
import { decisionText, isPlanApproval, modeName } from '../model/chat-text';
import { isCommandRequest, relativePath } from '../model/conversation';
import { dockFolded } from '../model/dock-fold';
import { PaletteColors } from '../model/palettes';
import { say } from '../model/words';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { dockIn } from '../common/Motion';
import { ActionButton } from '../common/Ui';
import { MarkdownView } from '../common/MarkdownView';
import { StatusGlyph } from '../common/StatusGlyph';
import { sessionFor } from '../common/SessionPage';
import { Session } from '../session/session';
import { confirmTap, tap } from '../platform/Haptics';
import { KEYBOARD_KEY, WINDOW_KEY, windowRoom } from '../platform/Keyboard';
import { CommandBlock } from './CommandBlock';

// The request a chat waits on, as a card floating over the composer (the Android app's
// ApprovalDock and QuestionDock): its kicker, what it asks in a body that scrolls once taller than
// two fifths of the screen, and its answers pinned under the body. With the keyboard up the card
// folds to one line when its body cannot show what it asks (model/dock-fold.ts); a tap on that line
// puts the keyboard away (onUnfold), which opens the card again.

interface AnswerOption {
  key: string;
  label: string;
  decision: string;
  choice: string | null;
}

const BODY_SHARE = 0.4;

function session(context: UIContext): Session {
  return sessionFor(context.getHostContext() as common.UIAbilityContext);
}

function fontScale(context: UIContext): number {
  const host = context.getHostContext() as common.UIAbilityContext;
  return host.config.fontSizeScale ?? 1;
}

@Component
export struct ApprovalCard {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(KEYBOARD_KEY) @Watch('refold') keyboard: number = 0;
  @StorageProp(WINDOW_KEY) @Watch('refold') windowHeight: number = 0;
  @Prop item: ChatItem;
  // The whole command, from the call the approval asks about; '' where it is not a command.
  @Prop command: string = '';
  @Prop roots: string[] = [];
  @Prop agent: string = '';
  @Prop operate: boolean = false;
  @Prop viewOnly: boolean = false;
  conversationId: string = '';
  onUnfold: () => void = () => {};
  @State busy: string = '';
  @State planMode: string = '';
  @State folded: boolean = false;
  private body: number | null = null;
  private content: number | null = null;

  refold(): void {
    const next = dockFolded({
      keyboard: this.keyboard, window: windowRoom(this.windowHeight), fontScale: fontScale(this.getUIContext()), typing: false, whole: true,
      body: this.body, content: this.content, folded: this.folded
    });
    if (next !== this.folded) this.folded = next;
  }

  private isCommand(): boolean {
    return this.item.approval !== null && isCommandRequest(this.item.approval.tool);
  }

  // A command reads as code under what the agent says it does; a file approval's detail is often
  // the file's name again.
  private title(): string {
    const approval = this.item.approval;
    if (approval === null) return '';
    return this.isCommand() && approval.detail !== null ? approval.detail : relativePath(approval.title, this.roots);
  }

  private code(): string | null {
    const approval = this.item.approval;
    if (approval === null) return null;
    if (this.isCommand()) return relativePath(this.command.length > 0 ? this.command : approval.title, this.roots);
    const detail = approval.detail;
    return detail !== null && !this.title().endsWith(detail.trim()) ? relativePath(detail, this.roots) : null;
  }

  private options(): AnswerOption[] {
    const approval = this.item.approval;
    if (approval === null) return [];
    const out: AnswerOption[] = [];
    if (approval.choices.length > 0) {
      for (const choice of approval.choices) out.push({ key: choice.id, label: choice.label ?? decisionText(choice.decision), decision: choice.decision, choice: choice.id });
    } else {
      for (const decision of approval.decisions) out.push({ key: decision, label: decisionText(decision), decision: decision, choice: null });
    }
    return out;
  }

  private primary(): AnswerOption | null {
    const allows = this.options().filter((option: AnswerOption) => option.decision !== 'deny');
    return allows.length > 0 ? allows[0] : null;
  }

  private deny(): AnswerOption | null {
    const denies = this.options().filter((option: AnswerOption) => option.decision === 'deny');
    return denies.length > 0 ? denies[0] : null;
  }

  // The lasting allows, and any second deny, as links under the two buttons.
  private links(): AnswerOption[] {
    const allows = this.options().filter((option: AnswerOption) => option.decision !== 'deny');
    const denies = this.options().filter((option: AnswerOption) => option.decision === 'deny');
    return allows.slice(1).concat(denies.slice(1));
  }

  private modes(): string[] {
    return this.item.approval !== null ? this.item.approval.runModes : [];
  }

  private shownMode(): string | null {
    const modes = this.modes();
    if (modes.indexOf(this.planMode) >= 0) return this.planMode;
    return modes.length > 0 ? modes[0] : null;
  }

  private async answer(option: AnswerOption): Promise<void> {
    const approval = this.item.approval;
    if (approval === null || this.busy.length > 0) return;
    confirmTap();
    this.busy = option.key;
    const plan = isPlanApproval(this.item) && option.decision !== 'deny' ? this.shownMode() : null;
    await session(this.getUIContext()).respond(this.conversationId, approval.requestId, option.decision, option.choice, plan, null);
    this.busy = '';
  }

  @Builder
  Kicker() {
    Row({ space: 6 }) {
      SymbolGlyph($r('sys.symbol.checkmark_shield'))
        .fontSize(14)
        .fontColor([this.colors.waiting])
      Text($r('app.string.needs_approval'))
        .fontSize(Type.sectionLabel.size)
        .lineHeight(Type.sectionLabel.line)
        .fontWeight(Type.sectionLabel.weight)
        .fontColor(this.colors.waiting)
    }
  }

  build() {
    if (this.folded) {
      FoldedCard({ approval: true, summary: this.title(), onOpen: () => this.onUnfold() })
    } else {
      // A Flex, not a Column: only a Flex passes a squeeze on to the body, which then scrolls and
      // folds the card, where a Column cut the answers off its bottom.
      Flex({ direction: FlexDirection.Column, alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(10) } }) {
        Scroll() {
          Column({ space: 10 }) {
            this.Kicker()
            Text(this.title())
              .fontSize(Type.rowTitle.size)
              .lineHeight(Type.rowTitle.line)
              .fontWeight(Type.rowTitle.weight)
              .fontColor(this.colors.text)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%')
            if (isPlanApproval(this.item) && this.item.approval !== null && this.item.approval.detail !== null) {
              // A plan is the agent's Markdown, read in full before it runs.
              Column() {
                MarkdownView({ text: this.item.approval.detail })
              }
              .width('100%')
              .padding(Space.md)
              .borderRadius(Radius.control)
              .backgroundColor(this.colors.raised)
            } else if (this.code() !== null && this.isCommand()) {
              CommandBlock({ command: this.code()!, lines: 4 })
            } else if (this.code() !== null) {
              Text(this.code()!)
                .fontSize(13)
                .lineHeight(18)
                .fontFamily('monospace')
                .fontColor(this.colors.textMuted)
                .maxLines(8)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
                .padding({ left: Space.md, right: Space.md, top: 9, bottom: 9 })
                .borderRadius(Radius.tile)
                .backgroundColor(this.colors.raised)
            }
            if (this.operate && isPlanApproval(this.item) && this.modes().length > 0) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.modes(), (mode: string) => {
                  Text(modeName(this.agent, mode))
                    .fontSize(Type.meta.size + 1)
                    .fontWeight(600)
                    .fontColor(this.shownMode() === mode ? this.colors.primaryText : this.colors.text)
                    .padding({ left: Space.md, right: Space.md, top: 7, bottom: 7 })
                    .margin({ right: Space.sm, bottom: Space.sm })
                    .borderRadius(Radius.pill)
                    .backgroundColor(this.shownMode() === mode ? this.colors.primary : this.colors.raised)
                    .accessibilityDescription(this.shownMode() === mode ? say('current') : '')
                    .onClick(() => {
                      tap();
                      this.planMode = mode;
                    })
                }, (mode: string) => `${mode}:${this.shownMode()}`)
              }
            }
          }
          .alignItems(HorizontalAlign.Start)
          .width('100%')
          .onAreaChange((_: Area, area: Area) => {
            this.content = Number(area.height);
            this.refold();
          })
        }
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Auto)
        .edgeEffect(EdgeEffect.None)
        .constraintSize({ maxHeight: windowRoom(this.windowHeight) * BODY_SHARE })
        .flexShrink(1)
        .onAreaChange((_: Area, area: Area) => {
          this.body = Number(area.height);
          this.refold();
        })
        // Out of the scrolling part, so the warning is never half cut off above the answers.
        if (this.item.approval !== null && this.item.approval.reason !== null) {
          Text(this.item.approval.reason)
            .fontSize(Type.meta.size)
            .lineHeight(Type.meta.line)
            .fontColor(this.colors.textMuted)
            .width('100%')
            .flexShrink(0)
        }
        if (this.operate) {
          Row({ space: Space.sm }) {
            if (this.deny() !== null) {
              Column() {
                ActionButton({ label: this.deny()!.label, busy: this.busy === this.deny()!.key, disabled: this.busy.length > 0 && this.busy !== this.deny()!.key, onTap: () => this.answer(this.deny()!) })
              }
              .layoutWeight(1)
            }
            if (this.primary() !== null) {
              Column() {
                ActionButton({ label: this.primary()!.label, kind: 'primary', busy: this.busy === this.primary()!.key, disabled: this.busy.length > 0 && this.busy !== this.primary()!.key, onTap: () => this.answer(this.primary()!) })
              }
              .layoutWeight(1)
            }
          }
          .width('100%')
          .flexShrink(0)
          ForEach(this.links(), (option: AnswerOption) => {
            Row() {
              if (this.busy === option.key) {
                LoadingProgress()
                  .width(18)
                  .height(18)
                  .color(this.colors.accent)
              } else {
                Text(option.label)
                  .fontSize(Type.rowSub.size)
                  .fontWeight(600)
                  .fontColor(option.decision === 'deny' ? this.colors.danger : this.colors.accent)
              }
            }
            .constraintSize({ minHeight: 32 })
            .padding({ left: Space.md, right: Space.md })
            .flexShrink(0)
            .enabled(this.busy.length === 0)
            .onClick(() => this.answer(option))
          }, (option: AnswerOption) => `${option.key}:${this.busy === option.key}`)
        } else if (this.viewOnly) {
          Text($r('app.string.view_only'))
            .fontSize(Type.meta.size)
            .fontColor(this.colors.textMuted)
            .width('100%')
            .flexShrink(0)
        }
      }
      .width('100%')
      .height('auto')
      .flexShrink(1)
      .padding(14)
      .borderRadius(Radius.floating)
      .backgroundColor(this.colors.surface)
      .border({ width: 0.5, color: this.colors.border })
      .shadow({ radius: 20, color: this.colors.shadow, offsetY: 6 })
      .transition(dockIn())
    }
  }
}

@Component
export struct QuestionCard {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(KEYBOARD_KEY) @Watch('refold') keyboard: number = 0;
  @StorageProp(WINDOW_KEY) @Watch('refold') windowHeight: number = 0;
  @Prop item: ChatItem;
  @Prop operate: boolean = false;
  @Prop viewOnly: boolean = false;
  conversationId: string = '';
  onUnfold: () => void = () => {};
  @State picked: Map<string, string[]> = new Map<string, string[]>();
  @State busy: boolean = false;
  @State folded: boolean = false;
  private typing: boolean = false;
  private body: number | null = null;
  private content: number | null = null;

  refold(): void {
    const next = dockFolded({
      keyboard: this.keyboard, window: windowRoom(this.windowHeight), fontScale: fontScale(this.getUIContext()), typing: this.typing, whole: false,
      body: this.body, content: this.content, folded: this.folded
    });
    if (next !== this.folded) this.folded = next;
  }

  private questions(): QuestionEntry[] {
    return this.item.question !== null ? this.item.question.questions : [];
  }

  private typed(entry: QuestionEntry): string {
    if (entry.freeTextField === null) return '';
    const values = this.picked.get(entry.freeTextField) ?? [];
    return values.length > 0 ? values[0] : '';
  }

  private chosen(entry: QuestionEntry, option: QuestionOption): boolean {
    return (this.picked.get(entry.id) ?? []).indexOf(option.id ?? option.label) >= 0;
  }

  private answered(entry: QuestionEntry): boolean {
    return this.typed(entry).trim().length > 0 || (entry.freeTextField !== entry.id && (this.picked.get(entry.id) ?? []).length > 0);
  }

  private complete(): boolean {
    return this.questions().every((entry: QuestionEntry) => this.answered(entry));
  }

  private toggle(entry: QuestionEntry, option: QuestionOption): void {
    const value = option.id ?? option.label;
    const next = new Map<string, string[]>(this.picked);
    const now = next.get(entry.id) ?? [];
    if (entry.multiSelect) next.set(entry.id, now.indexOf(value) >= 0 ? now.filter((each: string) => each !== value) : now.concat([value]));
    else {
      next.set(entry.id, [value]);
      if (entry.freeTextField !== null) next.delete(entry.freeTextField);
    }
    this.picked = next;
  }

  private write(entry: QuestionEntry, text: string): void {
    const field = entry.freeTextField;
    if (field === null) return;
    const next = new Map<string, string[]>(this.picked);
    if (text.length > 0) next.set(field, [text]);
    else next.delete(field);
    if (text.trim().length > 0 && !entry.multiSelect && field !== entry.id) next.delete(entry.id);
    this.picked = next;
  }

  private async submit(): Promise<void> {
    const question = this.item.question;
    if (question === null || this.busy) return;
    const answers = new Map<string, string[]>(this.picked);
    for (const entry of question.questions) {
      const field = entry.freeTextField;
      if (field === null) continue;
      const text = this.typed(entry).trim();
      if (text.length > 0) answers.set(field, [text]);
      else answers.delete(field);
    }
    confirmTap();
    this.busy = true;
    await session(this.getUIContext()).respond(this.conversationId, question.requestId, 'allow', null, null, answers);
    this.busy = false;
  }

  build() {
    if (this.folded) {
      FoldedCard({ approval: false, summary: this.questions().length > 0 ? this.questions()[0].question : '', onOpen: () => this.onUnfold() })
    } else {
      Flex({ direction: FlexDirection.Column, alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(10) } }) {
        Row({ space: 6 }) {
          StatusGlyph({ status: 'waiting', side: 14 })
          Text($r('app.string.asks_you'))
            .fontSize(Type.sectionLabel.size)
            .lineHeight(Type.sectionLabel.line)
            .fontWeight(Type.sectionLabel.weight)
            .fontColor(this.colors.waiting)
        }
        .width('100%')
        .flexShrink(0)
        Scroll() {
          Column({ space: Space.md }) {
            ForEach(this.questions(), (entry: QuestionEntry) => {
              Column({ space: Space.sm }) {
                Text(entry.question)
                  .fontSize(Type.rowTitle.size)
                  .lineHeight(Type.rowTitle.line)
                  .fontWeight(Type.rowTitle.weight)
                  .fontColor(this.colors.text)
                  .width('100%')
                ForEach(entry.options, (option: QuestionOption) => {
                  Row({ space: Space.sm }) {
                    Column({ space: 2 }) {
                      Text(option.label)
                        .fontSize(Type.rowSub.size + 1)
                        .fontWeight(600)
                        .fontColor(this.colors.text)
                      if (option.description !== null) {
                        Text(option.description)
                          .fontSize(Type.meta.size)
                          .lineHeight(Type.meta.line)
                          .fontColor(this.colors.textMuted)
                      }
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)
                    if (this.chosen(entry, option)) {
                      SymbolGlyph($r('sys.symbol.checkmark_circle'))
                        .fontSize(18)
                        .fontColor([this.colors.selected])
                    }
                  }
                  .width('100%')
                  .padding(Space.md)
                  .borderRadius(Radius.control)
                  .backgroundColor(this.colors.raised)
                  .border({ width: 1.5, color: this.chosen(entry, option) ? this.colors.selected : Color.Transparent })
                  .accessibilityGroup(true)
                  .accessibilityDescription(this.chosen(entry, option) ? say('current') : '')
                  .onClick(() => {
                    if (!this.operate) return;
                    tap();
                    this.toggle(entry, option);
                  })
                }, (option: QuestionOption) => `${entry.id}:${option.id ?? option.label}:${this.chosen(entry, option)}`)
                if (entry.freeTextField !== null) {
                  TextInput({ text: this.typed(entry), placeholder: $r('app.string.write_own_answer') })
                    .width('100%')
                    .fontSize(Type.rowSub.size + 1)
                    .fontColor(this.colors.text)
                    .placeholderColor(this.colors.textMuted)
                    .backgroundColor(this.colors.raised)
                    .borderRadius(Radius.control)
                    .maxLength(2000)
                    .enabled(this.operate && !this.busy)
                    .onChange((value: string) => this.write(entry, value))
                    // Typing in it, the card stays open: the field must stay in view.
                    .onEditChange((editing: boolean) => {
                      this.typing = editing;
                      this.refold();
                    })
                }
              }
              .width('100%')
            }, (entry: QuestionEntry) => `${this.item.question !== null ? this.item.question.requestId : ''}:${entry.id}`)
          }
          .width('100%')
          .onAreaChange((_: Area, area: Area) => {
            this.content = Number(area.height);
            this.refold();
          })
        }
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Auto)
        .edgeEffect(EdgeEffect.None)
        .constraintSize({ maxHeight: windowRoom(this.windowHeight) * BODY_SHARE })
        .flexShrink(1)
        .onAreaChange((_: Area, area: Area) => {
          this.body = Number(area.height);
          this.refold();
        })
        if (this.operate) {
          ActionButton({ label: say('submit_answer'), kind: 'primary', busy: this.busy, disabled: !this.complete(), onTap: () => this.submit() })
            .flexShrink(0)
        } else if (this.viewOnly) {
          Text($r('app.string.view_only'))
            .fontSize(Type.meta.size)
            .fontColor(this.colors.textMuted)
            .width('100%')
            .flexShrink(0)
        }
      }
      .width('100%')
      .height('auto')
      .flexShrink(1)
      .padding(14)
      .borderRadius(Radius.floating)
      .backgroundColor(this.colors.surface)
      .border({ width: 0.5, color: this.colors.border })
      .shadow({ radius: 20, color: this.colors.shadow, offsetY: 6 })
      .transition(dockIn())
    }
  }
}

// A folded card: what kind of request and what it asks, on one line.
@Component
struct FoldedCard {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop approval: boolean = true;
  @Prop summary: string = '';
  onOpen: () => void = () => {};

  build() {
    Row({ space: 6 }) {
      if (this.approval) {
        SymbolGlyph($r('sys.symbol.checkmark_shield'))
          .fontSize(14)
          .fontColor([this.colors.waiting])
      } else {
        StatusGlyph({ status: 'waiting', side: 14 })
      }
      Text(this.approval ? $r('app.string.needs_approval') : $r('app.string.asks_you'))
        .fontSize(Type.sectionLabel.size)
        .fontWeight(Type.sectionLabel.weight)
        .fontColor(this.colors.waiting)
      Text(this.summary)
        .fontSize(Type.rowSub.size + 1)
        .fontColor(this.colors.text)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      SymbolGlyph($r('sys.symbol.chevron_up'))
        .fontSize(16)
        .fontColor([this.colors.text3])
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: Space.md, bottom: Space.md })
    .borderRadius(Radius.floating)
    .backgroundColor(this.colors.surface)
    .border({ width: 0.5, color: this.colors.border })
    .shadow({ radius: 20, color: this.colors.shadow, offsetY: 6 })
    .accessibilityGroup(true)
    .onClick(() => {
      tap();
      this.onOpen();
    })
  }
}
