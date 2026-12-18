import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import { ChatView, Delivery, Session } from '../session/session';
import { ChatDiff, ChatImage, ChatItem, StageState, Todo, ToolCall, approvalTool, chatItemKey, latestState, openRequest } from '../model/chat';
import { ChatRow, chatRows } from '../model/chat-rows';
import { RowSource } from '../common/RowSource';
import { uniqueKeys } from '../model/row-changes';
import { CONTEXT_COMPACTED, ContextUse, contextUse, diffCounts, exitCode, readableNotice, resolutionText, runSummary, toolLabel, toolStatus, turnText,
  usageLimitText } from '../model/chat-text';
import { BackgroundWork, LIMIT_SOON_MS, backgroundCount, backgroundLabel, backgroundWork, canStop, limitAt, limitText, ranFor } from '../model/background';
import { TodoCheck, TodoGroup, checklistDone, checklistOpen, handOverDraft } from '../model/todos';
import { Conversation, agentName, conversationWorking, relativePath, where } from '../model/conversation';
import { windowCrowded } from '../model/dock-fold';
import { sessionFor } from '../common/SessionPage';
import { MarkdownView } from '../common/MarkdownView';
import { ChatImageView } from '../common/ChatImageView';
import { sheetOptions } from '../common/Sheet';
import { confirmTap, tap } from '../platform/Haptics';
import { LOCKED_KEY } from '../platform/AppLock';
import { KEYBOARD_KEY, WINDOW_KEY, windowRoom } from '../platform/Keyboard';
import { say } from '../model/words';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { TranslationState, needsTranslation } from '../model/translation';
import { AgentAvatar, TypeSize } from '../common/Ui';
import { MOTION_KEY } from '../common/Motion';
import { barGlass } from '../common/Glass';
import { withAlpha } from '../model/backdrops';
import { ChatTitle } from '../chat/ChatTitle';
import { UserMessage } from '../chat/UserMessage';
import { StepsList } from '../chat/Steps';
import { ApprovalCard, QuestionCard } from '../chat/RequestCards';
import { ComposerChips } from '../chat/ComposerChips';
import { BackgroundSheet } from '../chat/BackgroundSheet';
import { QueuedMessages } from '../chat/QueuedMessages';
import { Composer } from '../chat/Composer';
import { CallerQuestions, DelegationQuestions, DelegationResults, TaskReviewCard, WaiterDock } from '../chat/HandedOut';
import { AskedQuestion, TaskReview, askedIn, delegationsOffered, taskCallsToReview } from '../model/handed-out';
import { agentQuestionCallIds, agentResultCallIds } from '../model/delegation-delivery';
import { MAX_CHAT_FILES, UploadedFile, textWithoutUploadedFiles, uploadedFiles } from '../model/uploaded-files';
import { IconButton } from '../common/Ui';

// A chat's title bar, title and subtitle: the list starts below it while the bar overlays it.
const TITLE_BAR_HEIGHT = 56;

@Builder
export function ChatBuilder(name: string, param: Object) {
  ChatPage({ conversationId: typeof param === 'string' ? param : '' })
}

// One conversation: its messages and the agent's work as they stream in, then the dock floating
// over the list's bottom: the request it waits on, the chips row (to-dos, background work, the
// agent's steps), the queue and the composer while this phone may operate. The dock's parts are in
// chat/; this page holds the messages, the draft and how the parts reach each other.
@Component
struct ChatPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @StorageProp(MOTION_KEY) motion: boolean = true;
  @StorageProp(KEYBOARD_KEY) keyboard: number = 0;
  @StorageProp(WINDOW_KEY) windowHeight: number = 0;
  @State version: number = 0;
  @State draft: string = '';
  // Pictures already uploaded for the message being written.
  @State draftImages: ChatImage[] = [];
  // Files already kept in the conversation's folder for it.
  @State draftFiles: UploadedFile[] = [];
  // How tall the dock over the bottom of the list is: with the system's glass the messages scroll
  // under it, and the list leaves this much room after its last one.
  @State dockHeight: number = 0;
  // The page's own height (shrunk above the keyboard): the dock never grows past the title bar, so
  // a request card gives up its room, and folds, rather than run under it.
  @State pageHeight: number = 0;
  // False while the page slides in: the list holds no rows then, because building the ones on screen
  // (Markdown and all) blocks the main thread for about a second, and the slide cannot move while it
  // does. The rows come once the slide is over.
  @State ready: boolean = false;
  private readyTimer: number = -1;
  // The rows the list builds lazily, only those on screen and a few around them.
  private source: RowSource = new RowSource();
  private inputController: TextAreaController = new TextAreaController();
  @State open: string = '';
  // The background list the working line opens.
  @State backgroundShown: boolean = false;
  // Ticks while background work runs, for how long each has run and its time limit.
  @State now: number = Date.now();
  private clock: number = -1;
  conversationId: string = '';
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private scroller: Scroller = new Scroller();
  private pathStack: NavPathStack | null = null;
  // Whether what this chat handed out is followed: once it is known not to be a member's.
  private following: boolean = false;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.followHandedOut();
    });
    this.version = session.version;
    this.followHandedOut();
    // Watched even while offline: the session reads every watched chat again once it connects.
    session.watch(this.conversationId);
    this.readyTimer = setTimeout(() => this.openRows(), 900);
    this.clock = setInterval(() => {
      if (this.backgroundOut().length > 0) this.now = Date.now();
    }, 1000);
  }

  // The session, read through the change counter so that whatever shows it redraws on a change:
  // ArkUI redraws only what read a state that changed.
  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  // A finished reply in another language than the one the user reads, on a computer that
  // translates for this phone.
  private foreign(item: ChatItem): boolean {
    return !item.streaming && item.text.length > 0 && this.live().translateSupported() && needsTranslation(item.text, this.live().translateTo);
  }

  private translated(item: ChatItem): TranslationState | null {
    return this.live().translation(this.conversationId, chatItemKey(item));
  }

  // The reply as shown: its translation, unless the user turned back to the original.
  private shownText(item: ChatItem): string {
    const result = this.translated(item);
    if (result === null || result.state !== 'done' || this.live().showingOriginal(this.conversationId, chatItemKey(item))) return item.text;
    return result.text;
  }

  // Every row as the list shows it now: what the page holds of it (opened, translated) folded into
  // its version, so a change there redraws it.
  private shownRows(): ChatRow[] {
    const rows: ChatRow[] = this.rows();
    const keys: string[] = uniqueKeys(rows.map((row: ChatRow): string => row.key));
    return rows.map((row: ChatRow, index: number): ChatRow => {
      const opened = this.open === row.key || this.open.startsWith(`${row.key}/`) || (row.item !== null && this.open === row.item.id);
      const shown: ChatRow = {
        key: keys[index], kind: row.kind, item: row.item, tools: row.tools,
        version: `${row.version}:${opened ? 'open' : ''}:${this.translationMark(row)}:${this.handedOutMark(row)}`
      };
      return shown;
    });
  }

  // What the rows were last read for. The page draws again for many reasons (a letter typed, the
  // dock's height, the glass settling), none of which changes a row: only the chat's change counter
  // and the opened row do (a translation or its language changes the counter too).
  private rowsFor: string = '';

  // Read as the page draws: the source follows, once per change of what the rows are made of
  // instead of once per draw (up to 200 rows read, each with its translation).
  private refreshRows(): number {
    if (!this.ready) return 0;
    const reading = `${this.conversationId}|${this.version}|${this.open}`;
    if (reading !== this.rowsFor) {
      this.rowsFor = reading;
      this.source.set(this.shownRows());
    }
    return this.source.totalCount();
  }

  // A row's translation as it stands, for its key: the row is drawn again when it changes, or when
  // the language or the computer's support for translating does.
  private translationMark(row: ChatRow): string {
    const item = row.item;
    if (row.kind !== 'item' || item === null || item.kind !== 'assistant') return '';
    const result = this.translated(item);
    const original = this.live().showingOriginal(this.conversationId, chatItemKey(item));
    return `${this.live().translateTo}:${this.live().translateSupported()}:${result === null ? '' : result.state}:${original}`;
  }

  // A question message's row is drawn again when a question in it is answered or the phone's
  // access changes, which its own text does not show.
  private handedOutMark(row: ChatRow): string {
    const item = row.item;
    if (row.kind !== 'item' || item === null || agentQuestionCallIds(item).length === 0) return '';
    return `${this.live().canOperate()}:${this.asked(item).map((each: AskedQuestion) => each.openId).join(',')}`;
  }

  // With auto-translate on, a foreign reply is translated once it comes on screen.
  private autoTranslate(item: ChatItem): void {
    if (!this.live().autoTranslate || !this.foreign(item) || this.translated(item) !== null) return;
    this.live().translate(this.conversationId, chatItemKey(item), item.text);
  }

  @Builder
  TranslateBar(item: ChatItem) {
    Row({ space: Space.xs }) {
      if (this.translated(item) !== null && this.translated(item)!.state === 'pending') {
        LoadingProgress()
          .width(14)
          .height(14)
          .color(this.colors.text3)
        Text($r('app.string.translating'))
          .fontSize(12)
          .fontColor(this.colors.text3)
      } else if (this.translated(item) !== null && this.translated(item)!.state === 'done') {
        Text(this.live().showingOriginal(this.conversationId, chatItemKey(item)) ? $r('app.string.show_translation') : $r('app.string.show_original'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent)
          .onClick(() => this.live().toggleOriginal(this.conversationId, chatItemKey(item)))
        Text(this.translated(item)!.model.length > 0 ? say('translated_by', this.translated(item)!.model) : say('translated_by_default'))
          .fontSize(12)
          .fontColor(this.colors.text3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      } else {
        Text(this.translated(item) !== null && this.translated(item)!.state === 'failed' ? $r('app.string.retry_translation') : $r('app.string.translate'))
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.accent)
          .onClick(() => {
            tap();
            this.live().translate(this.conversationId, chatItemKey(item), item.text, true);
          })
        if (this.translated(item) !== null && this.translated(item)!.state === 'failed') {
          Text(this.translated(item)!.error)
            .fontSize(12)
            .fontColor(this.colors.danger)
            .maxLines(2)
            .layoutWeight(1)
        }
      }
    }
    .width('100%')
  }

  // The slide is over: the list gets its rows.
  private openRows(): void {
    if (this.ready) return;
    if (this.readyTimer >= 0) clearTimeout(this.readyTimer);
    this.readyTimer = -1;
    this.ready = true;
  }

  aboutToDisappear(): void {
    if (this.readyTimer >= 0) clearTimeout(this.readyTimer);
    if (this.clock >= 0) clearInterval(this.clock);
    if (this.unsubscribe !== null) this.unsubscribe();
    this.live().unwatch(this.conversationId);
    if (this.following) this.live().unfollowHandedOut(this.conversationId);
  }

  // A delegated member's chat hands nothing out of its own; any other's members and tasks are
  // followed while it is open, for its 委派 button and what it answers in place.
  private followHandedOut(): void {
    const conversation = this.conversation();
    if (this.following || this.session === null || conversation === null || conversation.parentId !== null) return;
    this.following = true;
    this.session.followHandedOut(this.conversationId);
  }

  private delegationsShown(): boolean {
    const conversation = this.conversation();
    return conversation !== null && delegationsOffered(conversation, this.live().delegationsSupported(), this.live().agentCallsOf(this.conversationId));
  }

  private reviews(): TaskReview[] {
    return taskCallsToReview(this.live().taskCallsOf(this.conversationId), this.live().tasks);
  }

  private asked(item: ChatItem): AskedQuestion[] {
    return askedIn(item, this.live().agentCallsOf(this.conversationId), this.live().taskCallsOf(this.conversationId));
  }

  private openChat(id: string): void {
    if (this.pathStack !== null) this.pathStack.pushPathByName('chat', id);
  }

  // Back the way the user came when that was the caller's chat, rather than stacking it again.
  private openCaller(caller: string): void {
    const stack = this.pathStack;
    if (stack === null) return;
    const names = stack.getAllPathName();
    const below = names.length - 2;
    if (below >= 0 && names[below] === 'chat' && stack.getParamByIndex(below) === caller) {
      stack.pop();
    } else if (below >= 1 && names[below] === 'delegations' && stack.getParamByIndex(below) === caller && names[below - 1] === 'chat' &&
      stack.getParamByIndex(below - 1) === caller) {
      stack.popToIndex(below - 1);
    } else {
      stack.pushPathByName('chat', caller);
    }
  }

  private conversation(): Conversation | null {
    return this.live().conversations.get(this.conversationId) ?? null;
  }

  private items(): ChatItem[] {
    return this.live().chatItems(this.conversationId);
  }

  private chat(): ChatView | null {
    return this.live().chats.get(this.conversationId) ?? null;
  }

  private request(): ChatItem | null {
    return openRequest(this.items());
  }

  private requestId(): string {
    const request = this.request();
    if (request === null) return '';
    if (request.approval !== null) return request.approval.requestId;
    return request.question !== null ? request.question.requestId : '';
  }

  // The whole command an approval asks to run, from the call it asks about; '' where the chat does
  // not hold that call (the card then shows the request's own title).
  private requestCommand(): string {
    const request = this.request();
    if (request === null) return '';
    const tool = approvalTool(this.items(), request);
    return tool !== null && tool.input !== null ? tool.input : '';
  }

  private stage(): StageState | null {
    return latestState(this.items());
  }

  private operate(): boolean {
    const conversation = this.conversation();
    return this.live().canOperate() && conversation !== null && conversation.parentId === null;
  }

  // At work and not waiting on the user: what the working line in the list shows.
  private working(): boolean {
    return this.underWay() && this.request() === null;
  }

  // A turn under way, a request of it waiting or not: the steps and the composer's stop stay while
  // the user is asked, as on Android.
  private underWay(): boolean {
    const conversation = this.conversation();
    return conversation !== null && conversationWorking(conversation);
  }

  private rows(): ChatRow[] {
    return chatRows(this.items(), this.working(), this.request());
  }

  // Running subagents and background commands, for the working line, the chip and their list.
  private backgroundOut(): BackgroundWork[] {
    return backgroundWork(this.items());
  }

  // Only background work left running: the turn is over, and a message starts the next one.
  private onlyBackground(): boolean {
    const conversation = this.conversation();
    return conversation !== null && conversation.betweenTurns;
  }

  // The agent's steps while some remain, from the stage's state as the desktop's dock reads it.
  private checklist(): Todo[] {
    const stage = this.stage();
    return stage !== null && this.underWay() && checklistOpen(stage.todos) ? stage.todos : [];
  }

  // The conversation's to-dos, where the computer shows them to phones.
  private todoGroups(): TodoGroup[] {
    return this.live().todosShown() ? this.live().todosOf(this.conversationId) : [];
  }

  private stopWork(work: BackgroundWork): void {
    confirmTap();
    this.live().stopBackground(this.conversationId, work.item.id);
  }

  private stoppable(work: BackgroundWork): boolean {
    return this.live().backgroundStoppable() && canStop(work.tool);
  }

  private stoppingIds(): string[] {
    return this.backgroundOut().filter((work: BackgroundWork) => this.live().stoppingWork(this.conversationId, work.item.id))
      .map((work: BackgroundWork) => work.item.id);
  }

  // A turn under way, as opposed to only background work: then the input queues and offers a stop.
  private turnRunning(): boolean {
    return this.underWay() && !this.onlyBackground();
  }

  // Whether a message can go into the turn running now, as the desktop's 「立刻插入」: the agent
  // takes one (the stage's steerable) and is at work, not only on background work.
  private canInsert(): boolean {
    const stage = this.stage();
    return stage !== null && stage.steerable && this.turnRunning();
  }

  // The options are offered from the composer while there is a stage to set or a hand-off to make.
  private optionsOffered(): boolean {
    const conversation = this.conversation();
    return this.stage() !== null || (conversation !== null && this.live().canHandOff());
  }

  private roots(): string[] {
    const conversation = this.conversation();
    return conversation === null ? [] : conversation.projectPaths;
  }

  // The keyboard away, as a tap on a folded card and a drag of the messages ask.
  private dismissKeyboard(): void {
    this.inputController.stopEditing();
    try {
      this.getUIContext().getFocusController().clearFocus();
    } catch (error) {
      console.info(`[antumi] focus not cleared: ${JSON.stringify(error)}`);
    }
  }

  private chipsShown(): boolean {
    return !windowCrowded(this.keyboard, windowRoom(this.windowHeight))
      && (this.todoGroups().length > 0 || this.backgroundOut().length > 0 || this.checklist().length > 0);
  }

  private context(): ContextUse | null {
    const conversation = this.conversation();
    if (conversation === null) return null;
    const stage = this.stage();
    return stage !== null && stage.contextUsed !== null ? contextUse(stage.contextUsed, stage.contextWindow) : contextUse(conversation.contextUsed, conversation.contextWindow);
  }

  @Builder
  TitleBar() {
    ChatTitle({
      title: this.conversation() !== null && this.conversation()!.title.length > 0 ? this.conversation()!.title : say('untitled'),
      place: this.conversation() !== null ? where(this.conversation()!) : '',
      context: this.context() !== null ? this.context()!.text : '',
      tone: this.context() !== null ? this.context()!.tone : 'quiet'
    })
  }

  // The 委派 page, once the conversation has handed work out (as the Android app's nav bar).
  @Builder
  TitleActions() {
    Row() {
      if (this.delegationsShown()) {
        IconButton({ icon: $r('sys.symbol.person_2'), label: say('delegations'), onTap: () => {
          if (this.pathStack !== null) this.pathStack.pushPathByName('delegations', this.conversationId);
        } })
      }
    }
    // The bar's height, so the button centres on the back button rather than sitting at the top.
    .height(TITLE_BAR_HEIGHT)
    .padding({ right: Space.md })
  }

  @Builder
  UserBubble(item: ChatItem) {
    Column({ space: Space.xs }) {
      UserMessage({ text: textWithoutUploadedFiles(item.text, item.references), images: item.images, files: uploadedFiles(item.references), session: this.live() })
      if (this.delivery(item) !== null) {
        Row({ space: Space.sm }) {
          Text(this.deliveryText(this.delivery(item)!))
            .fontSize(12)
            .fontColor(this.deliveryFailed(this.delivery(item)!) ? this.colors.danger : this.colors.textMuted)
          if (this.deliveryFailed(this.delivery(item)!) && this.operate()) {
            Text($r('app.string.restore_message'))
              .fontSize(12)
              .fontColor(this.colors.accent)
              .onClick(() => {
                const message = this.live().takeBack(this.conversationId, this.delivery(item)!.ref);
                if (message === null) return;
                const text = textWithoutUploadedFiles(message.text, message.references);
                this.draft = this.draft.length > 0 && text.length > 0 ? `${this.draft}\n${text}` : this.draft + text;
                const held = new Set<string>(this.draftImages.map((each: ChatImage) => each.id));
                this.draftImages = this.draftImages.concat(message.images.filter((each: ChatImage) => !held.has(each.id)));
                const files = new Set<string>(this.draftFiles.map((each: UploadedFile) => each.path));
                this.draftFiles = this.draftFiles.concat(uploadedFiles(message.references).filter((each: UploadedFile) => !files.has(each.path))).slice(0, MAX_CHAT_FILES);
              })
          }
        }
      } else if (item.delivery === 'undelivered') {
        Text($r('app.string.message_failed'))
          .fontSize(12)
          .fontColor(this.colors.danger)
      }
    }
    .alignItems(HorizontalAlign.End)
    .width('100%')
  }

  private delivery(item: ChatItem): Delivery | null {
    return this.live().delivery(this.conversationId, item.id);
  }

  private deliveryFailed(delivery: Delivery): boolean {
    return delivery.phase === 'failed' || delivery.phase === 'notSent';
  }

  private deliveryText(delivery: Delivery): string {
    const phase = delivery.phase === 'sending' ? say('message_sending') : delivery.phase === 'sent' ? say('message_sent') :
      delivery.phase === 'notSent' ? say('message_not_sent') : say('message_failed');
    return delivery.error !== null ? `${phase} · ${delivery.error}` : phase;
  }

  @Builder
  ToolLine(tool: ToolCall, key: string) {
    Column({ space: Space.xs }) {
      Row({ space: Space.sm }) {
        Text(toolLabel(tool))
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(toolStatus(tool) === 'failed' ? this.colors.danger : this.colors.text)
        Text(relativePath(tool.description ?? tool.title, this.roots()))
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (diffCounts(tool) !== null) {
          // Added in green, removed in red, each only where there is any, as the desktop shows them.
          Text() {
            if (diffCounts(tool)!.added > 0) {
              Span(`+${diffCounts(tool)!.added}`)
                .fontColor(this.colors.success)
            }
            if (diffCounts(tool)!.added > 0 && diffCounts(tool)!.removed > 0) {
              Span(' ')
            }
            if (diffCounts(tool)!.removed > 0) {
              Span(`−${diffCounts(tool)!.removed}`)
                .fontColor(this.colors.danger)
            }
          }
          .fontSize(12)
          .fontFamily('monospace')
        }
        if (exitCode(tool) !== null && exitCode(tool) !== 0) {
          Text(`exit ${exitCode(tool)}`)
            .fontSize(12)
            .fontColor(this.colors.danger)
        }
        if (toolStatus(tool) === 'running') {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(this.colors.text3)
            .accessibilityText($r('app.string.working'))
        } else if (toolStatus(tool) === 'denied') {
          Text($r('app.string.tool_denied')).fontSize(12).fontColor(this.colors.textMuted)
        } else if (toolStatus(tool) === 'interrupted') {
          Text($r('app.string.tool_interrupted')).fontSize(12).fontColor(this.colors.textMuted)
        }
      }
      .width('100%')
      .onClick(() => {
        this.open = this.open === key ? '' : key;
      })
      if (this.open === key) {
        if (tool.input !== null && tool.diffs.length === 0) {
          Text(tool.input.length > 2000 ? `${tool.input.slice(0, 2000)}…` : tool.input)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(this.colors.text)
            .copyOption(CopyOptions.LocalDevice)
            .padding(Space.sm)
            .borderRadius(Radius.sm)
            .backgroundColor(this.colors.codeBg)
            .width('100%')
        }
        ForEach(tool.diffs, (diff: ChatDiff) => {
          Text(`${diff.path}\n${diff.patch.length > 4000 ? diff.patch.slice(0, 4000) + '…' : diff.patch}`)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(this.colors.text)
            .padding(Space.sm)
            .borderRadius(Radius.sm)
            .backgroundColor(this.colors.codeBg)
            .width('100%')
        }, (diff: ChatDiff, index: number) => `${index}:${diff.path}`)
        if (tool.images.length > 0) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(tool.images, (picture: ChatImage) => {
              ChatImageView({ picture: picture, longSide: 160, session: this.live() })
                .margin({ right: Space.xs, bottom: Space.xs })
            }, (picture: ChatImage) => picture.id)
          }
          .width('100%')
        }
        if (tool.output !== null) {
          Text(tool.output.length > 4000 ? `${tool.output.slice(0, 4000)}…` : tool.output)
            .fontSize(12)
            .fontFamily('monospace')
            .fontColor(this.colors.textMuted)
            .copyOption(CopyOptions.LocalDevice)
            .padding(Space.sm)
            .borderRadius(Radius.sm)
            .backgroundColor(this.colors.codeBg)
            .width('100%')
        }
      }
    }
    .width('100%')
  }

  @Builder
  Tools(row: ChatRow) {
    Column({ space: Space.sm }) {
      if (row.tools.length === 1) {
        this.ToolLine(row.tools[0], row.key)
      } else {
        Row({ space: Space.sm }) {
          if (this.open === row.key) {
            SymbolGlyph($r('sys.symbol.chevron_down'))
              .fontSize(14)
              .fontColor([this.colors.textMuted])
          } else {
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([this.colors.textMuted])
          }
          Text(runSummary(row.tools))
            .fontSize(14)
            .fontColor(this.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (row.tools.some((tool: ToolCall) => tool.status === 'running')) {
            LoadingProgress()
              .width(16)
              .height(16)
              .color(this.colors.text3)
          }
        }
        .width('100%')
        .accessibilityGroup(true)
        .accessibilityDescription(this.open === row.key ? $r('app.string.collapse') : $r('app.string.expand'))
        .onClick(() => {
          this.open = this.open === row.key ? '' : row.key;
        })
        if (this.open === row.key) {
          ForEach(row.tools, (tool: ToolCall, index: number) => {
            this.ToolLine(tool, `${row.key}/${index}`)
          }, (tool: ToolCall, index: number) => `${row.key}/${index}:${tool.status}`)
        }
      }
    }
    .width('100%')
    .padding(Space.md)
    .borderRadius(Radius.md)
    .border({ width: 1, color: this.colors.border })
  }

  @Builder
  Item(item: ChatItem) {
    if (item.kind === 'user' && agentQuestionCallIds(item).length > 0) {
      DelegationQuestions({ asked: this.asked(item), operate: this.live().canOperate() })
    } else if (item.kind === 'user' && agentResultCallIds(item).length > 0) {
      DelegationResults({ item: item })
    } else if (item.kind === 'user') {
      this.UserBubble(item)
    } else if (item.kind === 'assistant') {
      Column({ space: Space.xs }) {
        MarkdownView({ text: this.shownText(item) })
        if (this.foreign(item)) {
          this.TranslateBar(item)
        }
      }
      .width('100%')
      .onVisibleAreaChange([0.0, 0.2], (isExpanding: boolean, currentRatio: number) => {
        if (isExpanding && currentRatio > 0) this.autoTranslate(item);
      })
    } else if (item.kind === 'reasoning') {
      Column({ space: Space.xs }) {
        Text(`${say('thinking')} ${this.open === item.id ? '▾' : '▸'}`)
          .fontSize(13)
          .fontColor(this.colors.text3)
        if (this.open === item.id) {
          Text(item.text)
            .fontSize(14)
            .fontColor(this.colors.textMuted)
        }
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .onClick(() => {
        this.open = this.open === item.id ? '' : item.id;
      })
    } else if (item.approval !== null) {
      Row({ space: Space.sm }) {
        Text(relativePath(item.approval.title, this.roots()))
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .maxLines(2)
          .layoutWeight(1)
        Text(resolutionText(item.approval.resolution))
          .fontSize(12)
          .fontColor(item.approval.resolution === 'denied' || item.approval.resolution === 'cancelled' ? this.colors.textMuted : this.colors.success)
      }
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .border({ width: 1, color: this.colors.border })
    } else if (item.question !== null) {
      Row({ space: Space.sm }) {
        Text(item.question.questions.length > 0 ? item.question.questions[0].question : '')
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .maxLines(2)
          .layoutWeight(1)
        Text(resolutionText(item.question.resolution))
          .fontSize(12)
          .fontColor(this.colors.textMuted)
      }
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .border({ width: 1, color: this.colors.border })
    } else if (item.turn !== null) {
      Text(turnText(item.turn, Date.now()))
        .fontSize(12)
        .fontColor(item.turn.state === 'completed' ? this.colors.text3 : item.turn.state === 'interrupted' ? this.colors.waiting : this.colors.danger)
        .width('100%')
    } else if (item.notice !== null) {
      if (item.text === CONTEXT_COMPACTED) {
        Text(`—— ${say('context_compacted')} ——`)
          .fontSize(12)
          .fontColor(this.colors.text3)
          .textAlign(TextAlign.Center)
          .width('100%')
      } else {
        Column({ space: Space.sm }) {
          Text(readableNotice(item.text, Date.now()))
            .fontSize(13)
            .fontColor(item.notice.level === 'error' ? this.colors.danger : item.notice.level === 'warning' ? this.colors.waiting : this.colors.textMuted)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
          if (item.notice.retry && this.operate()) {
            Button(item.notice.retryStops ? $r('app.string.stop_and_retry') : $r('app.string.reconnect_and_retry'))
              .fontSize(13)
              .backgroundColor(this.colors.raised)
              .fontColor(this.colors.text)
              .onClick(() => {
                this.live().retryTurn(this.conversationId, item.stageId, item.id);
              })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
      }
    } else if (item.usageLimit !== null) {
      Text(usageLimitText(item.usageLimit, Date.now()))
        .fontSize(13)
        .fontColor(item.usageLimit.status === 'continued' ? this.colors.textMuted : this.colors.waiting)
        .width('100%')
    } else if (item.kind === 'todos') {
      Column({ space: Space.sm }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.list_bullet'))
            .fontSize(15)
            .fontColor([this.colors.textMuted])
          Text($r('app.string.steps_title'))
            .fontSize(Type.rowSub.size + 1)
            .fontWeight(600)
            .fontColor(this.colors.text)
          Text(`${checklistDone(item.todos)}/${item.todos.length}`)
            .fontSize(Type.meta.size)
            .fontColor(this.colors.text3)
        }
        StepsList({ todos: item.todos })
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding(14)
      .borderRadius(Radius.group)
      .border({ width: 0.5, color: this.colors.border })
    }
  }

  @Builder
  Row(row: ChatRow) {
    if (row.kind === 'turn') {
      Row({ space: Space.sm }) {
        AgentAvatar({ agent: this.conversation() !== null ? this.conversation()!.agent : '', side: 22 })
        Text(this.conversation() !== null ? agentName(this.conversation()!.agent) : '')
          .fontSize(TypeSize.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.textMuted)
      }
      .width('100%')
      .margin({ top: Space.xs })
    } else if (row.kind === 'working') {
      this.Working()
    } else if (row.kind === 'tools') {
      this.Tools(row)
    } else if (row.item !== null) {
      this.Item(row.item)
    }
  }

  // While a turn runs, at the end of the conversation, as the desktop's working line: what the agent
  // is at, and what it has out in the background. With the turn over and only background work out,
  // that is the step itself. One piece is named, with its stop; several open a list.
  @Builder
  Working() {
    Column({ space: Space.xs }) {
      Row({ space: Space.sm }) {
        LoadingProgress()
          .width(18)
          .height(18)
          .color(this.colors.textMuted)
        Text(this.onlyBackground() && this.backgroundOut().length > 0 ? say('background_running', this.workingOut())
          : this.conversation() !== null && this.conversation()!.doing !== null ? this.conversation()!.doing! : say('working'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
      }
      .width('100%')
      if (this.backgroundOut().length > 0) {
        Row({ space: Space.sm }) {
          Text(this.onlyBackground() ? this.backgroundDetail() : `${say('background_out', this.workingOut())}${this.backgroundDetail().length > 0 ? ' · ' + this.backgroundDetail() : ''}`)
            .fontSize(12)
            .fontColor(this.soonLimit() !== null ? this.colors.waiting : this.colors.text3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (this.backgroundOut().length === 1 && this.stoppable(this.backgroundOut()[0])) {
            this.StopButton(this.backgroundOut()[0])
          } else if (this.backgroundOut().length > 1) {
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([this.colors.text3])
          }
        }
        .width('100%')
        .padding({ left: 26 })
        .accessibilityGroup(this.backgroundOut().length > 1)
        .onClick(() => {
          if (this.backgroundOut().length > 1) this.backgroundShown = true;
        })
        .bindSheet(this.backgroundShown && !this.locked, this.BackgroundList(), sheetOptions($r('app.string.background_list_title'), this.colors, false, () => {
          this.backgroundShown = false;
        }))
      }
    }
    .width('100%')
  }

  // What is out, named when it is one piece, counted by kind when several.
  private workingOut(): string {
    const work = this.backgroundOut();
    return work.length === 1 ? backgroundLabel(work[0].tool) : backgroundCount(work);
  }

  // For one piece: how long it has run and, for a command, when its time limit falls; for several,
  // the nearest limit once it is close enough to warn of.
  private backgroundDetail(): string {
    const work = this.backgroundOut();
    if (work.length === 1) {
      const at = limitAt(work[0]);
      return at === null ? ranFor(work[0], this.now) : `${ranFor(work[0], this.now)} · ${limitText(at, this.now)}`;
    }
    const soon = this.soonLimit();
    return soon === null ? '' : limitText(soon, this.now);
  }

  private soonLimit(): number | null {
    let nearest: number | null = null;
    for (const work of this.backgroundOut()) {
      const at = limitAt(work);
      if (at !== null && (nearest === null || at < nearest)) nearest = at;
    }
    return nearest !== null && nearest - this.now <= LIMIT_SOON_MS ? nearest : null;
  }

  @Builder
  StopButton(work: BackgroundWork) {
    Text(this.live().stoppingWork(this.conversationId, work.item.id) ? $r('app.string.background_stopping') : $r('app.string.background_stop'))
      .fontSize(12)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.live().stoppingWork(this.conversationId, work.item.id) ? this.colors.text3 : this.colors.danger)
      .padding({ left: Space.sm, right: Space.sm, top: 3, bottom: 3 })
      .borderRadius(Radius.pill)
      .backgroundColor(this.live().stoppingWork(this.conversationId, work.item.id) ? this.colors.raised : this.colors.dangerSoft)
      .accessibilityText(say('background_stop_named', backgroundLabel(work.tool)))
      .enabled(!this.live().stoppingWork(this.conversationId, work.item.id))
      .onClick(() => this.stopWork(work))
  }

  @Builder
  BackgroundList() {
    BackgroundSheet({
      work: this.backgroundOut(), now: this.now, stoppable: this.live().backgroundStoppable(), stopping: this.stoppingIds(),
      onStop: (work: BackgroundWork) => this.stopWork(work)
    })
  }

  build() {
    NavDestination() {
    Stack({ alignContent: Alignment.Bottom }) {
    Column() {
      if (this.conversation() === null) {
        Text($r('app.string.no_such_conversation'))
          .fontSize(14)
          .fontColor(this.colors.textMuted)
          .padding(Space.xl)
      } else {
        List({ space: Space.md, scroller: this.scroller }) {
          if (this.chat() !== null && this.chat()!.before !== null) {
            ListItem() {
              Text($r('app.string.load_older'))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.colors.text)
                .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.sm })
                .borderRadius(Radius.pill)
                .backgroundColor(this.colors.raised)
                .onClick(() => {
                  this.live().loadOlder(this.conversationId);
                })
            }
            .width('100%')
          }
          LazyForEach(this.source, (row: ChatRow) => {
            ListItem() {
              this.Row(row)
            }
          }, (row: ChatRow) => `${row.key}:${row.version}`)
        }
        // Built only on screen and two rows either side: each row cached is laid out in the first frame.
        .cachedCount(2)
        // The source follows the chat as the page draws.
        .id(`rows-${this.refreshRows() >= 0 ? this.conversationId : ''}`)
        .layoutWeight(1)
        .width('100%')
        .padding({ left: Space.lg, right: Space.lg })
        // Under the floating dock, the last message stays clear of it; under the glass title bar, the
        // first one (the bar overlays the page where the phone has the system's glass).
        .contentEndOffset(this.dockHeight)
        .contentStartOffset(TITLE_BAR_HEIGHT)
        .stackFromEnd(true)
        .scrollBar(BarState.Off)
        // Dragging the messages puts the keyboard away, as on the other phone apps.
        .onDidScroll((_: number, state: ScrollState) => {
          if (state === ScrollState.Scroll && this.keyboard > 0) this.dismissKeyboard();
        })
        if (this.live().notice !== null) {
          Text(this.live().notice)
            .fontSize(13)
            .fontColor(this.colors.danger)
            .padding({ left: Space.lg, right: Space.lg, top: Space.xs })
            .width('100%')
            .onClick(() => this.live().dismissNotice())
        }
      }
    }
    .width('100%')
    .height('100%')
    if (this.conversation() !== null) {
      this.Dock()
    }
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_: Area, area: Area) => {
      const height = Number(area.height);
      if (Math.abs(height - this.pageHeight) > 1) this.pageHeight = height;
    })
    }
    .title({ builder: this.TitleBar(), height: TITLE_BAR_HEIGHT },
      { barStyle: BarStyle.STACK, backgroundColor: withAlpha(this.colors.bg, 0.6), backgroundBlurStyle: BlurStyle.COMPONENT_THICK, systemMaterial: barGlass() })
    .menus(this.TitleActions())
    .backgroundColor(this.colors.bg)
    .onShown(() => {
      if (this.readyTimer >= 0) clearTimeout(this.readyTimer);
      this.readyTimer = setTimeout(() => this.openRows(), 450);
    })
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }

  // What sits under the messages: the request waiting on the user, the chips, the queue and the
  // input. It floats over the list's bottom, the messages scrolling under it.
  @Builder
  Dock() {
    Flex({ direction: FlexDirection.Column, alignItems: ItemAlign.Center, space: { main: LengthMetrics.vp(Space.sm) } }) {
      // What it handed out comes first: the tasks back for review, the members and tasks waiting on
      // the user, and what they asked it.
      ForEach(this.reviews(), (review: TaskReview) => {
        TaskReviewCard({
          call: review.call, acceptable: review.acceptable, operate: this.live().canOperate(), viewOnly: this.live().access() === 'view',
          onOpenTask: (taskId: string) => {
            if (this.pathStack !== null) this.pathStack.pushPathByName('task', taskId);
          }
        })
          .flexShrink(0)
      }, (review: TaskReview) => `${review.call.id}:${review.call.updatedAt}:${review.acceptable}`)
      if (this.conversation()!.parentId === null) {
        WaiterDock({ version: this.version, callerId: this.conversationId, onOpen: (id: string) => this.openChat(id), onUnfold: () => this.dismissKeyboard() })
          .flexShrink(0)
        CallerQuestions({ version: this.version, callerId: this.conversationId })
          .flexShrink(0)
      }
      if (this.request() !== null && this.request()!.approval !== null) {
        // One card per request: a new request starts with nothing picked and nothing pending.
        ForEach([this.requestId()], (id: string) => {
          ApprovalCard({
            item: this.request()!, command: this.requestCommand(), roots: this.roots(), agent: this.conversation()!.agent, operate: this.live().canOperate(),
            viewOnly: this.live().access() === 'view', conversationId: this.conversationId, onUnfold: () => this.dismissKeyboard()
          })
            // Set here, on the component: the card's own flexShrink leaves it whole and pushes the
            // composer under the keyboard.
            .flexShrink(1)
        }, (id: string) => id)
      }
      if (this.request() !== null && this.request()!.question !== null) {
        ForEach([this.requestId()], (id: string) => {
          QuestionCard({
            item: this.request()!, operate: this.live().canOperate(), viewOnly: this.live().access() === 'view', conversationId: this.conversationId,
            onUnfold: () => this.dismissKeyboard()
          })
            .flexShrink(1)
        }, (id: string) => id)
      }
      if (this.chipsShown()) {
        ComposerChips({
          groups: this.todoGroups(), steps: this.checklist(), work: this.backgroundOut(), now: this.now, stoppable: this.live().backgroundStoppable(),
          stopping: this.stoppingIds(), tickable: this.live().canOperate(), handsOver: this.operate(),
          onTick: (check: TodoCheck) => this.live().checkTodo(this.conversationId, check.groupId, check.itemId, check.done),
          onStop: (work: BackgroundWork) => this.stopWork(work),
          onHandOver: (text: string) => {
            // Not sent: the user reads it in the composer and sends it, as on the desktop.
            this.draft = handOverDraft(this.draft, text);
          }
        })
          .flexShrink(0)
      }
      if (this.conversation()!.parentId !== null) {
        // Driven by its caller: only read here, its requests answered, and a way back to the caller.
        Text($r('app.string.back_to_caller'))
          .fontSize(Type.rowSub.size + 1)
          .fontWeight(600)
          .fontColor(this.colors.accent)
          .padding({ top: Space.sm, bottom: Space.sm })
          .onClick(() => {
            tap();
            const caller = this.conversation() !== null ? this.conversation()!.parentId : null;
            if (caller !== null) this.openCaller(caller);
          })
          .flexShrink(0)
      } else if (this.operate()) {
        Column() {
          if (this.stage() !== null && this.stage()!.queue.length > 0) {
            QueuedMessages({ queue: this.stage()!.queue, canInsert: this.canInsert(), conversationId: this.conversationId, session: this.live() })
          }
          Composer({
            version: this.version, draft: $draft, draftImages: $draftImages, draftFiles: $draftFiles, turnRunning: this.turnRunning(), canInsert: this.canInsert(),
            optionsOffered: this.optionsOffered(), conversationId: this.conversationId, controller: this.inputController,
            onSent: () => {
              this.scroller.scrollEdge(Edge.Bottom);
            },
            onHandOff: () => {
              if (this.pathStack !== null) this.pathStack.pushPathByName('handoff', this.conversationId);
            }
          })
        }
        .width('100%')
        .flexShrink(0)
      } else if (this.live().access() === 'view') {
        Text($r('app.string.view_only'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
          .flexShrink(0)
      }
    }
    .width('100%')
    .height('auto')
    .constraintSize({ maxHeight: this.pageHeight > TITLE_BAR_HEIGHT ? this.pageHeight - TITLE_BAR_HEIGHT : '100%' })
    .padding({ left: Space.md, right: Space.md, top: Space.xs, bottom: Space.md })
    .onAreaChange((_: Area, area: Area) => {
      const height = Number(area.height);
      if (Math.abs(height - this.dockHeight) <= 1) return;
      // A dock that grows (the input gaining its options row over the keyboard) would cover the last
      // message: a list read to its end stays at its end.
      const atEnd = this.scroller.isAtEnd();
      this.dockHeight = height;
      if (atEnd) {
        setTimeout(() => {
          this.scroller.scrollEdge(Edge.Bottom);
        }, 0);
      }
    })
  }
}
