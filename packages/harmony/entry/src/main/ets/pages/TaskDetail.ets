import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import { Session } from '../session/session';
import { Task, taskStatusName } from '../model/task';
import { TaskAction, TaskRoute, taskActions, taskAssignee, taskMenu, taskProfile } from '../model/task-board';
import { startBlockerOf, startModeOf } from '../model/task-start';
import { conversationStatus, stateWord } from '../model/conversation-rows';
import { folderName } from '../model/conversation';
import { modeName } from '../model/chat-text';
import { AgentProfile, agentModeName } from '../model/agents';
import { StartModel } from '../model/start';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { MarkdownView } from '../common/MarkdownView';
import { FaceTile } from '../common/AgentFace';
import { ListGroup, ListRow, RowDivider } from '../common/ListGroup';
import { sheetOptions } from '../common/Sheet';
import { StatusGlyph, TaskGlyphView, conversationStatusColor } from '../common/StatusGlyph';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { ActionButton, EmptyState, IconButton, SectionLabel } from '../common/Ui';
import { PaletteColors } from '../model/palettes';
import { LOCKED_KEY } from '../platform/AppLock';
import { KEYBOARD_KEY } from '../platform/Keyboard';
import { confirmTap, tap } from '../platform/Haptics';

@Builder
export function TaskBuilder(name: string, param: Object) {
  if (param instanceof TaskRoute) {
    TaskPage({ taskId: param.id, sendBack: param.sendBack })
  } else {
    TaskPage({ taskId: typeof param === 'string' ? param : '' })
  }
}

interface ChatLinkInfo {
  id: string;
  label: string;
}

// Room on a link row's left, from its edge to where its text starts.
const LINK_PADDING = 14;
const SEND_BACK_FIELD = 'task-send-back';

// A task read on one page, as the Android app's TaskScreen: its title, what it is set to as tags,
// its chats and details, and the one or two actions its status offers fixed at the bottom; the
// rare ones behind the menu. Sending back opens a box in that bar for the sentence to send.
@Component
struct TaskPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @StorageProp(KEYBOARD_KEY) keyboard: number = 0;
  taskId: string = '';
  // Opened from the board's 打回: the box is open from the start.
  sendBack: boolean = false;
  @State version: number = 0;
  // start, done or cancel while it is asked of the computer; '' for none.
  @State busy: string = '';
  @State menuOpen: boolean = false;
  // The sentence a send-back carries while its box is open, null while it is closed.
  @State word: string | null = null;
  // The model's name as its agent's catalog gives it, '' until read or where it lists none.
  @State modelLabel: string = '';
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
    if (this.sendBack) this.word = '';
    this.readModelLabel();
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  private task(): Task | null {
    return this.live().tasks.get(this.taskId) ?? null;
  }

  private operates(): boolean {
    return this.live().status === 'online' && this.live().canOperate();
  }

  private async readModelLabel(): Promise<void> {
    const task = this.task();
    if (task === null || task.agent === null || task.model === null) return;
    const model = task.model;
    const models = await this.live().agentModels(task.agent, task.modelProvider);
    const found = (models ?? []).find((each: StartModel) => each.id === model);
    if (found !== undefined) this.modelLabel = found.label;
  }

  private actions(task: Task): TaskAction[] {
    return taskActions(task, this.live().tasks, this.operates());
  }

  private writing(task: Task): boolean {
    return this.word !== null && this.actions(task).some((each: TaskAction) => each.action === 'sendBack');
  }

  private profile(task: Task): AgentProfile | null {
    return taskProfile(task, this.live().agents);
  }

  // The words of the computer's start button for the mode it starts in.
  private startLabel(task: Task): string {
    const mode = startModeOf(task, this.live().tasks);
    if (mode === 'plan') return say('start_planning');
    if (mode === 'readOnly') return say('start_analysis');
    return say('execute_directly');
  }

  // Why a pending task does not start here; '' when it does, or when that is not news.
  private blockerText(task: Task): string {
    if (task.status !== 'pending' || !this.operates()) return '';
    const blocker = startBlockerOf(task, this.live().tasks);
    if (blocker === 'missing-repo') return say('needs_repo');
    if (blocker === 'missing-agent') return say('needs_agent');
    if (blocker === 'dependencies-unfinished') return say('needs_dependencies');
    if (blocker === 'planning') return say('planning_waits');
    return '';
  }

  private chats(task: Task): ChatLinkInfo[] {
    const out: ChatLinkInfo[] = [];
    if (task.conversationId !== null) out.push({ id: task.conversationId, label: say('task_conversation') });
    const analysis = task.sourceInvestigationConversationId ?? null;
    if (analysis !== null) out.push({ id: analysis, label: say('task_analysis') });
    return out;
  }

  private open(id: string): void {
    if (this.pathStack !== null) this.pathStack.pushPathByName('chat', id);
  }

  private async act(kind: string, run: () => Promise<Task | null>): Promise<Task | null> {
    confirmTap();
    this.busy = kind;
    const done = await run();
    this.busy = '';
    return done;
  }

  private async begin(): Promise<void> {
    const task = this.task();
    if (task === null) return;
    const mode = startModeOf(task, this.live().tasks);
    const started = await this.act('start', () => this.live().startTask(task.id, mode));
    // As on the computer, a start opens the task's chat, where its plan comes for approval.
    if (started !== null && started.conversationId !== null) this.open(started.conversationId);
  }

  // Sent as the chat's own message is, so a finished task's chat is resumed first; the chat then
  // shows it going out, or keeps it to send again if it fails.
  private sendWord(): void {
    const task = this.task();
    const text = (this.word ?? '').trim();
    if (task === null || task.conversationId === null || text.length === 0) return;
    confirmTap();
    this.live().submit(task.conversationId, text);
    this.word = null;
    this.open(task.conversationId);
  }

  private askCancel(): void {
    const task = this.task();
    if (task === null) return;
    this.getUIContext().showAlertDialog({
      title: $r('app.string.cancel_task'),
      message: say('cancel_task_confirm', task.title, task.status === 'running' ? say('agent_will_stop') : ''),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.cancel_task'),
        fontColor: this.colors.danger,
        action: () => {
          this.act('cancel', () => this.live().cancelTask(this.taskId));
        }
      }
    });
  }

  private press(action: string): void {
    const task = this.task();
    if (task === null) return;
    if (action === 'start') this.begin();
    else if (action === 'open') {
      const chat = task.conversationId ?? task.sourceInvestigationConversationId ?? null;
      if (chat !== null) this.open(chat);
    } else if (action === 'sendBack') this.word = '';
    else if (action === 'accept') this.act('done', () => this.live().finishTask(task.id));
  }

  private actionLabel(task: Task, action: string): string {
    if (action === 'start') return this.startLabel(task);
    if (action === 'open') return say('open_conversation');
    if (action === 'sendBack') return say('send_back');
    return say('accept');
  }

  private actionBusy(action: string): boolean {
    return (action === 'start' && this.busy === 'start') || (action === 'accept' && this.busy === 'done');
  }

  private chatWord(id: string): string {
    const chat = this.live().conversations.get(id);
    if (chat === undefined) return '';
    const word = stateWord(chat);
    if (word === 'approval') return say('needs_approval');
    if (word === 'question') return say('asks_you');
    if (word === 'working') return say('state_working');
    if (word === 'done') return say('state_done');
    if (word === 'failed') return say('state_failed');
    return say('state_idle');
  }

  private chatStatus(id: string): string {
    const chat = this.live().conversations.get(id);
    return chat === undefined ? '' : conversationStatus(chat);
  }

  // A fixed fact about the task: a quiet key before its value, on a soft fill.
  @Builder
  Tag(label: string, value: string, head: boolean) {
    Text() {
      Span(`${label} `)
        .fontColor(this.colors.text3)
      Span(value)
        .fontColor(this.colors.text)
    }
    .fontSize(13)
    .fontWeight(500)
    .maxLines(1)
    .textOverflow({ overflow: TextOverflow.Ellipsis })
    .ellipsisMode(head ? EllipsisMode.START : EllipsisMode.END)
    .flexShrink(1)
  }

  @Builder
  Tags(task: Task) {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
      Row({ space: 6 }) {
        TaskGlyphView({ status: task.status })
        this.Tag(say('chip_status'), taskStatusName(task.status), false)
      }
      .height(32)
      .padding({ left: 11, right: 11 })
      .borderRadius(Radius.pill)
      .backgroundColor(this.statusSoft(task.status))
      .accessibilityGroup(true)
      if (taskAssignee(task, this.live().agents).length > 0) {
        Row({ space: 6 }) {
          if (task.agent !== null) {
            FaceTile({
              agent: task.agent, faceId: this.profile(task) !== null ? this.profile(task)!.id : '',
              mascot: this.profile(task) !== null && this.profile(task)!.avatar !== null ? this.profile(task)!.avatar!.mascot : '',
              color: this.profile(task) !== null && this.profile(task)!.avatar !== null ? this.profile(task)!.avatar!.color : ''
            })
          }
          this.Tag(say('assignee'), taskAssignee(task, this.live().agents), false)
        }
        .height(32)
        .padding({ left: 11, right: 11 })
        .borderRadius(Radius.pill)
        .backgroundColor(this.colors.raised)
        .accessibilityGroup(true)
      }
      if (task.repos.length > 0) {
        this.IconTag($r('sys.symbol.folder'), say('project'), task.repos.map(folderName).join(' · '), false)
      }
      if (task.permissionMode !== null) {
        this.IconTag($r('sys.symbol.checkmark_shield'), say('chip_mode'),
          task.agent !== null ? modeName(task.agent, task.permissionMode) : agentModeName(task.permissionMode), false)
      }
      if (task.model !== null) {
        this.IconTag($r('sys.symbol.memory_module'), say('chip_model'), this.modelLabel.length > 0 ? this.modelLabel : task.model, this.modelLabel.length === 0)
      }
    }
    .width('100%')
  }

  @Builder
  IconTag(icon: Resource, label: string, value: string, head: boolean) {
    Row({ space: 6 }) {
      SymbolGlyph(icon)
        .fontSize(14)
        .fontColor([this.colors.textMuted])
        .flexShrink(0)
      this.Tag(label, value, head)
    }
    .height(32)
    .padding({ left: 11, right: 11 })
    .borderRadius(Radius.pill)
    .backgroundColor(this.colors.raised)
    .accessibilityGroup(true)
  }

  private statusSoft(status: string): string {
    if (status === 'running') return this.colors.runningSoft;
    if (status === 'review') return this.colors.waitingSoft;
    if (status === 'done') return this.colors.successSoft;
    return this.colors.raised;
  }

  // One of the task's chats with the state it is in; a chat the phone has not loaded says none.
  @Builder
  ChatLink(chat: ChatLinkInfo, first: boolean) {
    Column() {
      RowDivider(first, LINK_PADDING, this.colors.border)
      Row({ space: Space.sm }) {
        Text(chat.label)
          .fontSize(Type.rowTitle.size)
          .lineHeight(Type.rowTitle.line)
          .fontColor(this.colors.text)
        Row({ space: 6 }) {
          if (this.chatStatus(chat.id).length > 0) {
            StatusGlyph({ status: this.chatStatus(chat.id) })
          }
          if (this.chatWord(chat.id).length > 0) {
            Text(this.chatWord(chat.id))
              .fontSize(Type.rowSub.size)
              .fontColor(this.chatStatus(chat.id).length > 0 ? conversationStatusColor(this.colors, this.chatStatus(chat.id)) : this.colors.text3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1)
          }
        }
        .layoutWeight(1)
        .justifyContent(FlexAlign.End)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(16)
          .fontColor([this.colors.text3])
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: LINK_PADDING, right: LINK_PADDING })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .onClick(() => {
      tap();
      this.open(chat.id);
    })
  }

  @Builder
  ChatLinks(task: Task) {
    ForEach(this.chats(task), (chat: ChatLinkInfo, index: number) => {
      this.ChatLink(chat, index === 0)
    }, (chat: ChatLinkInfo, index: number) => `${index}:${chat.id}:${this.chatStatus(chat.id)}:${this.chatWord(chat.id)}`)
  }

  @Builder
  MenuButton() {
    Row() {
      if (this.task() !== null && taskMenu(this.task()!, this.operates()).length > 0) {
        IconButton({ icon: $r('sys.symbol.ellipsis_circle'), label: say('more_actions'), onTap: () => {
          this.menuOpen = true;
        } })
      }
    }
    // The bar's height, so the button centres on the back button rather than sitting at the top.
    .height(56)
    .padding({ right: Space.md })
  }

  @Builder
  MenuRows() {
    if (this.task() !== null && taskMenu(this.task()!, this.operates()).indexOf('markDone') >= 0) {
      ListRow({ icon: $r('sys.symbol.checkmark'), title: say('mark_done'), first: true, onTap: () => {
        this.menuOpen = false;
        this.act('done', () => this.live().finishTask(this.taskId));
      } })
    }
    if (this.task() !== null && taskMenu(this.task()!, this.operates()).indexOf('cancel') >= 0) {
      ListRow({ icon: $r('sys.symbol.xmark'), title: say('cancel_task'), tone: 'danger', first: taskMenu(this.task()!, this.operates()).length === 1, onTap: () => {
        this.menuOpen = false;
        this.askCancel();
      } })
    }
  }

  @Builder
  Menu() {
    Column() {
      ListGroup() {
        this.MenuRows()
      }
    }
    .width('100%')
    .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl })
    .backgroundColor(this.colors.bg)
  }

  // The one or two actions for its status, or the box for the sentence a send-back carries.
  @Builder
  Bar(task: Task) {
    Column({ space: Space.sm }) {
      if (this.writing(task)) {
        TextArea({ text: this.word ?? '', placeholder: $r('app.string.send_back_placeholder') })
          .fontSize(Type.rowSub.size + 1)
          .fontColor(this.colors.text)
          .placeholderColor(this.colors.text3)
          .backgroundColor(this.colors.raised)
          .borderRadius(Radius.control)
          .constraintSize({ minHeight: 44, maxHeight: 120 })
          .maxLength(4000)
          .id(SEND_BACK_FIELD)
          // Opened by a tap, the box takes the keyboard at once, as on Android.
          .onAppear(() => {
            try {
              this.getUIContext().getFocusController().requestFocus(SEND_BACK_FIELD);
            } catch (error) {
              console.info(`[antumi] send-back box not focused: ${JSON.stringify(error)}`);
            }
          })
          .accessibilityText($r('app.string.send_back'))
          .onChange((value: string) => {
            this.word = value;
          })
        Row({ space: Space.sm }) {
          ActionButton({ label: say('back'), onTap: () => {
            this.word = null;
          } })
            .layoutWeight(1)
          ActionButton({ label: say('send_back'), kind: 'brand', disabled: (this.word ?? '').trim().length === 0, onTap: () => this.sendWord() })
            .layoutWeight(1)
        }
        .width('100%')
      } else {
        Row({ space: Space.sm }) {
          ForEach(this.actions(task), (each: TaskAction) => {
            ActionButton({
              label: this.actionLabel(task, each.action), kind: each.primary ? 'primary' : 'secondary', busy: this.actionBusy(each.action),
              disabled: this.busy.length > 0 && !this.actionBusy(each.action), onTap: () => this.press(each.action)
            })
              .layoutWeight(1)
          }, (each: TaskAction) => `${each.action}:${each.primary}:${this.busy}:${this.actionLabel(task, each.action)}`)
        }
        .width('100%')
      }
    }
    .width('100%')
    .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: this.keyboard > 0 ? Space.sm : Space.sm + Space.xs })
    .border({ width: { top: 0.5 }, color: { top: this.colors.border } })
    // The page's own colour, as the gesture bar's strip under it: a lighter bar would end in a seam.
    .backgroundColor(this.colors.bg)
  }

  build() {
    NavDestination() {
      if (this.task() === null) {
        EmptyState({ icon: $r('sys.symbol.checkmark_square_on_square'), title: say('task_gone') })
      } else {
        Column() {
          Scroll() {
            Column({ space: Space.lg }) {
              Text(this.task()!.title)
                .fontSize(Type.detailTitle.size)
                .lineHeight(Type.detailTitle.line)
                .fontWeight(Type.detailTitle.weight)
                .fontColor(this.colors.text)
                .copyOption(CopyOptions.LocalDevice)
                .padding({ left: Space.xs, right: Space.xs })
                .width('100%')
              Column() {
                this.Tags(this.task()!)
              }
              .width('100%')
              .margin({ top: -Space.xs })
              if (this.blockerText(this.task()!).length > 0) {
                Text(this.blockerText(this.task()!))
                  .fontSize(Type.rowSub.size)
                  .lineHeight(Type.rowSub.line)
                  .fontColor(this.colors.textMuted)
                  .width('100%')
              }
              if (this.chats(this.task()!).length > 0) {
                ListGroup() {
                  this.ChatLinks(this.task()!)
                }
              }
              if (this.task()!.details.trim().length > 0) {
                Column({ space: 6 }) {
                  // In a Row: the label's layout weight, made for a row, stretches it down a column.
                  Row() {
                    SectionLabel({ title: say('task_details') })
                  }
                  .width('100%')
                  Column() {
                    MarkdownView({ text: this.task()!.details })
                  }
                  .width('100%')
                  .padding({ left: Space.md, right: Space.md })
                }
                .alignItems(HorizontalAlign.Start)
                .width('100%')
              }
            }
            .alignItems(HorizontalAlign.Start)
            .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: Space.xl })
          }
          .layoutWeight(1)
          .width('100%')
          .align(Alignment.Top)
          .scrollBar(BarState.Off)
          if (this.actions(this.task()!).length > 0) {
            this.Bar(this.task()!)
          }
        }
        .width('100%')
        .height('100%')
        .bindSheet(this.menuOpen && !this.locked, this.Menu(), sheetOptions(this.task()!.title, this.colors, false, () => {
          this.menuOpen = false;
        }))
      }
    }
    .title(say('task'))
    .menus(this.MenuButton())
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
