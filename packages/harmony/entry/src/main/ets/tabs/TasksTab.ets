import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Task, taskProject, taskStatusName } from '../model/task';
import { Conversation } from '../model/conversation';
import { AgentProfile } from '../model/agents';
import { conversationStatus, requestText } from '../model/conversation-rows';
import { FINISHED_SHOWN, PENDING_SHOWN, TaskAction, TaskRoute, TaskSections, allAccepted, taskActions, taskByline, taskProfile, taskProjects,
  taskSections, tasksToReview } from '../model/task-board';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Space, Type, currentColors } from '../common/Theme';
import { FaceTile, RingedAvatar } from '../common/AgentFace';
import { PaletteColors } from '../model/palettes';
import { ListGroup, MoreRow, RowDivider } from '../common/ListGroup';
import { TaskGlyphView } from '../common/StatusGlyph';
import { LinkBanner, TabTitle, TabRefresh } from '../common/TabPage';
import { EmptyState, SmallButton } from '../common/Ui';
import { ProjectFilter } from '../common/ProjectFilter';
import { confirmTap, tap } from '../platform/Haptics';

// Where a task row's text starts: its padding and the status column.
const ROW_STATUS_INSET = 12 + 24 + 4;
// A review card's side padding, where its hairline starts.
const CARD_PADDING = 14;
// Room under the last row for the needs-you bar floating over it.
const BOTTOM_ROOM = 44 + Space.sm + Space.lg;

interface RunningLine {
  text: string;
  // waiting, running or muted
  tone: string;
}

// The 任务 tab, as the Android app's TasksScreen: what is back for review first, then what runs,
// then what is still to start; finished tasks fold into one row, in a card of their own. Each task
// opens its page.
@Component
export struct TasksTab {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  // Whether the tab is what the user sees: the assignees' rings turn only then.
  @Prop shown: boolean = true;
  pathStack: NavPathStack = new NavPathStack();
  @State version: number = 0;
  @State pendingOpen: boolean = false;
  @State finishedShown: number = 0;
  // The picked project's path, '' for all: kept while the app runs, dropped with its computer.
  @State project: string = '';
  private computerKey: string | null = null;
  // Review cards whose acceptance is on its way to the computer.
  @State accepting: string[] = [];
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private cached: TaskSections | null = null;
  private cachedAt: string = '';

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.computerKey = session.current;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      if (session.current !== this.computerKey) {
        this.computerKey = session.current;
        this.project = '';
      }
    });
    this.version = session.version;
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

  private projects(): string[] {
    return taskProjects(this.live().tasks.values());
  }

  // A project no task is in any more stops narrowing the board.
  private narrowed(): string | null {
    return this.project.length > 0 && this.projects().indexOf(this.project) >= 0 ? this.project : null;
  }

  private sections(): TaskSections {
    const session = this.live();
    const key = `${this.version}|${this.project}`;
    if (this.cached === null || this.cachedAt !== key) {
      this.cached = taskSections(Array.from(session.tasks.values()), this.narrowed());
      this.cachedAt = key;
    }
    return this.cached;
  }

  private empty(): boolean {
    const sections = this.sections();
    return sections.review.length + sections.running.length + sections.pending.length + sections.finished.length === 0;
  }

  private open(task: Task): void {
    tap();
    this.pathStack.pushPathByName('task', task.id);
  }

  private chatOf(task: Task): Conversation | null {
    if (task.conversationId === null) return null;
    return this.live().conversations.get(task.conversationId) ?? null;
  }

  // What a running task's chat is at: waiting on the user or its current step, else who and where.
  private runningLine(task: Task): RunningLine {
    const chat = this.chatOf(task);
    if (chat !== null && conversationStatus(chat) === 'waiting') {
      const word = chat.request !== null && chat.request.kind === 'question' ? say('asks_you') : say('needs_approval');
      return { text: `${word} · ${requestText(chat)}`, tone: 'waiting' };
    }
    if (chat !== null && conversationStatus(chat) === 'running' && chat.doing !== null) return { text: chat.doing, tone: 'running' };
    return { text: taskByline(task, this.live().agents), tone: 'muted' };
  }

  private toneColor(tone: string): string {
    return tone === 'waiting' ? this.colors.waiting : tone === 'running' ? this.colors.running : this.colors.textMuted;
  }

  private ringOf(task: Task): string {
    const chat = this.chatOf(task);
    if (chat === null) return '';
    const status = conversationStatus(chat);
    return status === 'waiting' || status === 'running' ? status : '';
  }

  private rowKey(task: Task, index: number): string {
    const chat = this.chatOf(task);
    const profile = this.profileOf(task);
    return `${index === 0}:${task.id}:${task.updatedAt}:${task.status}:${task.title}:${chat !== null ? `${chat.turn}:${chat.doing ?? ''}:${chat.updatedAt}` : ''}:${this.shown}` +
      `:${profile !== null ? `${profile.name}:${profile.updatedAt}` : ''}:${this.live().status}:${this.accepting.indexOf(task.id) >= 0}`;
  }

  private profileOf(task: Task): AgentProfile | null {
    return taskProfile(task, this.live().agents);
  }

  private faceId(task: Task): string {
    const profile = this.profileOf(task);
    return profile !== null ? profile.id : '';
  }

  private mascot(task: Task): string {
    const profile = this.profileOf(task);
    return profile !== null && profile.avatar !== null ? profile.avatar.mascot : '';
  }

  private faceColor(task: Task): string {
    const profile = this.profileOf(task);
    return profile !== null && profile.avatar !== null ? profile.avatar.color : '';
  }

  private cardActions(task: Task): string[] {
    const operates = this.live().status === 'online' && this.live().canOperate();
    return taskActions(task, this.live().tasks, operates).map((each: TaskAction) => each.action);
  }

  private async accept(task: Task): Promise<void> {
    confirmTap();
    this.accepting = this.accepting.concat([task.id]);
    await this.live().finishTask(task.id);
    this.accepting = this.accepting.filter((id: string) => id !== task.id);
  }

  // A task back for review: who did it where, and accepting or sending it back right on the card.
  // Sending back takes a sentence, written on the task's page.
  @Builder
  ReviewCard(task: Task, first: boolean) {
    Column() {
      RowDivider(first, CARD_PADDING, this.colors.border)
      Column({ space: 4 }) {
        Text(task.title)
          .fontSize(Type.rowTitle.size)
          .lineHeight(Type.rowTitle.line)
          .fontWeight(600)
          .fontColor(this.colors.text)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Row({ space: 6 }) {
          if (task.agent !== null) {
            FaceTile({ agent: task.agent, faceId: this.faceId(task), mascot: this.mascot(task), color: this.faceColor(task) })
          }
          Text(taskByline(task, this.live().agents))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
        }
        .width('100%')
        if (this.cardActions(task).length > 0) {
          Row({ space: Space.sm }) {
            if (this.cardActions(task).indexOf('sendBack') >= 0) {
              SmallButton({ label: say('send_back'), disabled: this.accepting.indexOf(task.id) >= 0, onTap: () => {
                tap();
                this.pathStack.pushPathByName('task', new TaskRoute(task.id, true));
              } })
            }
            if (this.cardActions(task).indexOf('accept') >= 0) {
              SmallButton({
                label: say('accept'), primary: true, busy: this.accepting.indexOf(task.id) >= 0, disabled: this.accepting.indexOf(task.id) >= 0,
                onTap: () => {
                  this.accept(task);
                }
              })
            }
          }
          .width('100%')
          .justifyContent(FlexAlign.End)
          .margin({ top: 4 })
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: CARD_PADDING, right: CARD_PADDING, top: 10, bottom: 10 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .accessibilityText(`${task.title} · ${taskStatusName(task.status)}`)
    .onClick(() => this.open(task))
  }

  @Builder
  TaskRow(task: Task, first: boolean) {
    Column() {
      RowDivider(first, ROW_STATUS_INSET, this.colors.border)
      Row({ space: 4 }) {
        Column() {
          TaskGlyphView({ status: task.status })
        }
        .width(24)
        .height(20)
        .justifyContent(FlexAlign.Center)
        .alignSelf(task.status === 'running' ? ItemAlign.Start : ItemAlign.Center)
        Column({ space: 2 }) {
          Text(task.title)
            .fontSize(Type.rowTitle.size)
            .lineHeight(Type.rowTitle.line)
            .fontColor(task.status === 'abandoned' ? this.colors.textMuted : this.colors.text)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (task.status === 'running' && this.runningLine(task).text.length > 0) {
            Text(this.runningLine(task).text)
              .fontSize(Type.rowSub.size)
              .lineHeight(Type.rowSub.line)
              .fontColor(this.toneColor(this.runningLine(task).tone))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        if (task.status === 'running' && task.agent !== null) {
          RingedAvatar({
            agent: task.agent, faceId: this.faceId(task), mascot: this.mascot(task), color: this.faceColor(task), side: 24, status: this.ringOf(task),
            animate: this.shown
          })
            .margin({ left: Space.sm })
        } else if (task.status !== 'running' && taskProject(task).length > 0) {
          Text(taskProject(task))
            .fontSize(Type.meta.size)
            .fontColor(this.colors.text3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: '28%' })
            .margin({ left: Space.sm })
        }
      }
      .width('100%')
      .constraintSize({ minHeight: task.status === 'running' ? 52 : 44 })
      .padding({ left: 12, right: 14, top: 8, bottom: 8 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .accessibilityText(`${task.title} · ${taskStatusName(task.status)}`)
    .onClick(() => this.open(task))
  }

  @Builder
  ReviewRows() {
    ForEach(this.sections().review, (task: Task, index: number) => {
      this.ReviewCard(task, index === 0)
    }, (task: Task, index: number) => this.rowKey(task, index))
  }

  @Builder
  RunningRows() {
    ForEach(this.sections().running, (task: Task, index: number) => {
      this.TaskRow(task, index === 0)
    }, (task: Task, index: number) => this.rowKey(task, index))
  }

  @Builder
  PendingRows() {
    ForEach(this.pendingOpen ? this.sections().pending : this.sections().pending.slice(0, PENDING_SHOWN), (task: Task, index: number) => {
      this.TaskRow(task, index === 0)
    }, (task: Task, index: number) => this.rowKey(task, index))
    if (this.sections().pending.length > PENDING_SHOWN) {
      MoreRow({
        label: this.pendingOpen ? say('show_fewer') : say('more_tasks', this.sections().pending.length - PENDING_SHOWN),
        expanded: this.pendingOpen,
        onTap: () => {
          this.pendingOpen = !this.pendingOpen;
        }
      })
    }
  }

  // The finished ones folded into one row; opened, a page of them at a time.
  @Builder
  FinishedRows() {
    MoreRow({
      label: allAccepted(this.sections().finished) ? say('tasks_finished', this.sections().finished.length) : say('tasks_closed', this.sections().finished.length),
      glyph: 'done',
      expanded: this.finishedShown > 0,
      first: true,
      onTap: () => {
        this.finishedShown = this.finishedShown > 0 ? 0 : FINISHED_SHOWN;
      }
    })
    ForEach(this.sections().finished.slice(0, this.finishedShown), (task: Task, index: number) => {
      this.TaskRow(task, false)
    }, (task: Task, index: number) => this.rowKey(task, index + 1))
    if (this.finishedShown > 0 && this.sections().finished.length > this.finishedShown) {
      MoreRow({
        label: say('more_tasks', this.sections().finished.length - this.finishedShown),
        onTap: () => {
          this.finishedShown = this.finishedShown + FINISHED_SHOWN;
        }
      })
    }
  }

  private reconnect(): void {
    const session = this.live();
    if (session.status === 'online') session.refresh();
    else if (session.current !== null) session.connect(session.current);
  }

  build() {
    TabRefresh({ pulls: this.live().status === 'online', refresh: () => this.live().refresh() }) {
      Scroll() {
        Column({ space: Space.lg }) {
          TabTitle({
            title: say('tab_tasks'),
            note: tasksToReview(this.live().tasks.values()) > 0 ? say('review_note', tasksToReview(this.live().tasks.values())) : ''
          })
          LinkBanner({
            status: this.live().status,
            onRetry: () => this.reconnect(),
            onPair: () => this.pathStack.pushPathByName('pair', '')
          })
          ProjectFilter({ projects: this.projects(), project: this.narrowed() ?? '', onChange: (project: string) => {
            this.project = project;
          } })
          if (this.empty()) {
            EmptyState({ icon: $r('sys.symbol.checkmark_square_on_square'), title: this.narrowed() !== null ? say('no_project_tasks') : say('no_tasks') })
          }
          if (this.sections().review.length > 0) {
            ListGroup({ title: taskStatusName('review'), count: this.sections().review.length, taskStatus: 'review' }) {
              this.ReviewRows()
            }
          }
          if (this.sections().running.length > 0) {
            ListGroup({ title: taskStatusName('running'), count: this.sections().running.length, taskStatus: 'running' }) {
              this.RunningRows()
            }
          }
          if (this.sections().pending.length > 0) {
            ListGroup({ title: taskStatusName('pending'), count: this.sections().pending.length, taskStatus: 'pending' }) {
              this.PendingRows()
            }
          }
          if (this.sections().finished.length > 0) {
            ListGroup() {
              this.FinishedRows()
            }
          }
        }
        .width('100%')
        .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: BOTTOM_ROOM })
      }
      .width('100%')
      .height('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
    }
  }
}
