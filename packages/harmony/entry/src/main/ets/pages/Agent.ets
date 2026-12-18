import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import { Session } from '../session/session';
import { AgentProfile, activityText, agentActivity, agentModeName, homeOf } from '../model/agents';
import { AgentWork, WorkEntry, WorkSections, entryTarget, handedOutKey, workEmpty, workSections } from '../model/agent-work';
import { RoutineSummary, routinesOf } from '../model/routines';
import { Conversation, agentName, ago } from '../model/conversation';
import { conversationStatus } from '../model/conversation-rows';
import { Task } from '../model/task';
import { StartModel } from '../model/start';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { ListGroup, MoreRow, RowDivider } from '../common/ListGroup';
import { StatusGlyph, TaskGlyphView } from '../common/StatusGlyph';
import { ActionButton, EmptyState } from '../common/Ui';
import { RingedAvatar } from '../common/AgentFace';
import { RoutineRow } from '../common/RoutineRow';
import { tap } from '../platform/Haptics';

@Builder
export function AgentBuilder(name: string, param: Object) {
  AgentPage({ profileId: typeof param === 'string' ? param : '' })
}

// Finished tasks shown before the rest fold behind a row.
const DONE_SHOWN = 3;
// Lines of the description shown before it unfolds on a tap.
const DESCRIPTION_LINES = 3;
// Where a work row's text starts: its padding and the status column.
const ROW_STATUS_INSET = 12 + 24 + 4;

interface WorkGroup {
  key: string;
  title: string;
  entries: WorkEntry[];
}

// One saved agent, as the Android app's AgentScreen: its face and what it is set to, a way to its
// home conversation, and its work as its page on the computer lists it, read-only, with what waits
// or runs pulled to the top, then its routines and what it finished lately.
@Component
struct AgentPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  profileId: string = '';
  @State version: number = 0;
  @State now: number = Date.now();
  @State work: AgentWork | null = null;
  // loading, read or failed
  @State workState: string = 'loading';
  @State doneOpen: boolean = false;
  @State descriptionOpen: boolean = false;
  @State descriptionLong: boolean = false;
  @State modelLabel: string = '';
  @State opening: boolean = false;
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private pathStack: NavPathStack | null = null;
  private gone: boolean = false;
  private timer: number = -1;
  // What the work was last read for: the link, the board and the members' turns.
  private workFor: string = '';
  private labelFor: string = '';

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.readLater();
      this.labelLater();
    });
    this.version = session.version;
    this.readLater();
    this.labelLater();
  }

  aboutToDisappear(): void {
    this.gone = true;
    if (this.unsubscribe !== null) this.unsubscribe();
    if (this.timer >= 0) clearTimeout(this.timer);
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  private profile(): AgentProfile | null {
    const agents = this.live().agents;
    if (agents === null) return null;
    return agents.find((each: AgentProfile) => each.id === this.profileId) ?? null;
  }

  // Read again as tasks or members' turns change, as the computer's page does, a moment after.
  private readLater(): void {
    const session = this.live();
    if (session.status !== 'online') return;
    const tasks: string[] = [];
    session.tasks.forEach((task: Task) => tasks.push(`${task.id}:${task.status}:${task.updatedAt}`));
    const key = `${session.current}:${session.welcome !== null ? session.welcome.deviceId : ''}:${tasks.sort().join(',')}:${handedOutKey(session.conversations.values())}`;
    if (key === this.workFor) return;
    this.workFor = key;
    if (this.timer >= 0) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = -1;
      this.readWork();
    }, 300);
  }

  private async readWork(): Promise<void> {
    const work = await this.live().agentWork(this.profileId);
    if (this.gone) return;
    this.work = work;
    this.workState = work === null ? 'failed' : 'read';
    this.now = Date.now();
  }

  // The model's name as the agent's catalog gives it; its id until then, or where none does.
  private labelLater(): void {
    const profile = this.profile();
    const session = this.live();
    if (profile === null || profile.model === null || session.status !== 'online') return;
    const key = `${session.current}:${profile.agent}:${profile.modelProvider ?? ''}:${profile.model}`;
    if (key === this.labelFor) return;
    this.labelFor = key;
    this.findLabel(profile, key);
  }

  private async findLabel(profile: AgentProfile, key: string): Promise<void> {
    const models = await this.live().agentModels(profile.agent, profile.modelProvider);
    if (this.gone || key !== this.labelFor) return;
    const found = models === null ? undefined : models.find((model: StartModel) => model.id === profile.model);
    this.modelLabel = found !== undefined ? found.label : '';
  }

  private ringOf(profile: AgentProfile): string {
    const activity = agentActivity(profile.id, this.live().conversations.values());
    return activity !== null && activity.status !== 'idle' ? activity.status : '';
  }

  private home(): Conversation | null {
    const profile = this.profile();
    return profile === null ? null : homeOf(profile, this.live().conversations);
  }

  private homeActive(): boolean {
    const home = this.home();
    if (home === null) return false;
    const status = conversationStatus(home);
    return status === 'waiting' || status === 'running';
  }

  private sections(): WorkSections | null {
    return this.work === null ? null : workSections(this.work);
  }

  private onHandsCount(): number {
    const sections = this.sections();
    return (this.homeActive() ? 1 : 0) + (sections !== null ? sections.onHands.length : 0);
  }

  private groups(): WorkGroup[] {
    const sections = this.sections();
    if (sections === null) return [];
    const all: WorkGroup[] = [
      { key: 'tasks', title: say('work_tasks'), entries: sections.tasks },
      { key: 'threads', title: say('work_threads'), entries: sections.threads },
      { key: 'calls', title: say('work_calls'), entries: sections.calls },
      { key: 'handedOut', title: say('work_handed_out'), entries: sections.handedOut },
      { key: 'runs', title: say('work_runs'), entries: sections.runs }
    ];
    return all.filter((group: WorkGroup) => group.entries.length > 0);
  }

  private routines(): RoutineSummary[] {
    return routinesOf(this.live().routines ?? [], this.profileId);
  }

  private operates(): boolean {
    return this.live().status === 'online' && this.live().canOperate();
  }

  private openChat(id: string): void {
    if (this.pathStack !== null) this.pathStack.pushPathByName('chat', id);
  }

  // Its home where the phone holds it; else the computer's, which it opens where there is none.
  private async message(): Promise<void> {
    const home = this.home();
    if (home !== null) {
      this.openChat(home.id);
      return;
    }
    if (this.opening) return;
    this.opening = true;
    const id = await this.live().openAgentHome(this.profileId);
    this.opening = false;
    if (id !== null && !this.gone) this.openChat(id);
  }

  private async openMember(id: string): Promise<void> {
    const read = await this.live().conversationToOpen(id, true);
    if (read !== null && !this.gone) this.openChat(read);
  }

  private open(entry: WorkEntry): void {
    const target = entryTarget(entry, this.live().conversations);
    if (target === null) return;
    if (target.kind === 'task') {
      if (this.pathStack !== null) this.pathStack.pushPathByName('task', target.id);
    } else if (target.kind === 'chat') {
      this.openChat(target.id);
    } else if (this.live().status === 'online') {
      this.openMember(target.id);
    }
  }

  private opens(entry: WorkEntry): boolean {
    const target = entryTarget(entry, this.live().conversations);
    return target !== null && (target.kind !== 'member' || this.live().status === 'online');
  }

  private toneColor(tone: string): string {
    return tone === 'waiting' ? this.colors.waiting : tone === 'running' ? this.colors.running : this.colors.textMuted;
  }

  // Whether the description runs past its three lines at this width.
  private measureDescription(text: string, width: number): void {
    const context = this.getUIContext();
    const size = context.getMeasureUtils().measureTextSize({
      textContent: text, fontSize: Type.rowSub.size, lineHeight: Type.rowSub.line, constraintWidth: width
    });
    const height = typeof size.height === 'number' ? context.px2vp(size.height) : 0;
    this.descriptionLong = height > Type.rowSub.line * DESCRIPTION_LINES + 1;
  }

  @Builder
  ReadOnlyChip(value: string) {
    Text(value)
      .fontSize(13)
      .fontWeight(500)
      .fontColor(this.colors.text)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .height(28)
      .padding({ left: 11, right: 11 })
      .borderRadius(Radius.pill)
      .backgroundColor(this.colors.raised)
  }

  @Builder
  Head(profile: AgentProfile) {
    Column({ space: Space.xs }) {
      RingedAvatar({
        agent: profile.agent, faceId: profile.id, mascot: profile.avatar !== null ? profile.avatar.mascot : '',
        color: profile.avatar !== null ? profile.avatar.color : '', side: 72,
        status: this.ringOf(profile)
      })
      Text(profile.name)
        .fontSize(Type.detailTitle.size)
        .lineHeight(Type.detailTitle.line)
        .fontWeight(Type.detailTitle.weight)
        .fontColor(this.colors.text)
        .textAlign(TextAlign.Center)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (profile.description.trim().length > 0) {
        Text(profile.description.trim())
          .fontSize(Type.rowSub.size)
          .lineHeight(Type.rowSub.line)
          .fontColor(this.colors.textMuted)
          .textAlign(TextAlign.Center)
          .maxLines(this.descriptionOpen ? 1000 : DESCRIPTION_LINES)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .onAreaChange((_old: Area, area: Area) => {
            if (typeof area.width === 'number') this.measureDescription(profile.description.trim(), area.width);
          })
          .accessibilityText(profile.description.trim())
          .onClick(() => {
            if (!this.descriptionLong) return;
            tap();
            this.descriptionOpen = !this.descriptionOpen;
          })
      }
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Center, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
        this.ReadOnlyChip(agentName(profile.agent))
        if (profile.model !== null) {
          this.ReadOnlyChip(this.modelLabel.length > 0 ? this.modelLabel : profile.model)
        }
        if (profile.mode !== null) {
          this.ReadOnlyChip(agentModeName(profile.mode))
        }
      }
      .width('100%')
      .margin({ top: Space.xs })
      Column() {
        if (this.home() !== null || this.operates()) {
          ActionButton({ label: say('send_message'), kind: 'primary', icon: $r('sys.symbol.message'), busy: this.opening, onTap: () => this.message() })
        } else {
          Text(say('agent_home_missing'))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
            .textAlign(TextAlign.Center)
            .width('100%')
        }
      }
      .width('100%')
      .margin({ top: Space.sm })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .padding({ bottom: Space.xs })
  }

  @Builder
  WorkRow(glyph: string, taskGlyph: boolean, title: string, line: string, tone: string, at: number, first: boolean, opens: boolean, onTap: () => void) {
    Column() {
      RowDivider(first, ROW_STATUS_INSET, this.colors.border)
      Row({ space: 4 }) {
        Column() {
          if (taskGlyph) {
            TaskGlyphView({ status: glyph })
          } else {
            StatusGlyph({ status: glyph })
          }
        }
        .width(24)
        .height(20)
        .justifyContent(FlexAlign.Center)
        .alignSelf(ItemAlign.Start)
        Column({ space: 2 }) {
          Row({ space: Space.sm }) {
            Text(title)
              .fontSize(Type.rowTitle.size)
              .lineHeight(Type.rowTitle.line)
              .fontColor(this.colors.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            Text(ago(at, this.now))
              .fontSize(Type.meta.size)
              .fontColor(this.colors.text3)
          }
          .width('100%')
          .constraintSize({ minHeight: 20 })
          if (line.length > 0) {
            Text(line)
              .fontSize(Type.rowSub.size)
              .lineHeight(Type.rowSub.line)
              .fontColor(this.toneColor(tone))
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: 12, right: 14, top: 7, bottom: 7 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(opens ? this.colors.press : Color.Transparent) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .accessibilityText(line.length > 0 ? `${title} · ${line}` : title)
    .onClick(() => {
      if (!opens) return;
      tap();
      onTap();
    })
  }

  @Builder
  EntryRows(entries: WorkEntry[], firstAfter: boolean) {
    ForEach(entries, (entry: WorkEntry, index: number) => {
      this.WorkRow(entry.glyph, entry.taskGlyph, entry.title, entry.line, entry.active.length > 0 ? entry.active : 'muted', entry.at,
        index === 0 && !firstAfter, this.opens(entry), () => this.open(entry))
    }, (entry: WorkEntry, index: number) => `${index === 0 && !firstAfter}:${JSON.stringify(entry)}:${this.now}:${this.opens(entry)}`)
  }

  // Its home first while it waits or works: its sentence is the one the agent list shows.
  @Builder
  OnHands() {
    if (this.homeActive()) {
      this.WorkRow(conversationStatus(this.home()!), false, say('agent_home'),
        activityText({ status: conversationStatus(this.home()!), lead: this.home()!, count: 1, at: this.home()!.updatedAt }),
        conversationStatus(this.home()!), this.home()!.updatedAt, true, true, () => this.openChat(this.home()!.id))
    }
    if (this.sections() !== null) {
      this.EntryRows(this.sections()!.onHands, this.homeActive())
    }
  }

  @Builder
  Done() {
    ForEach(this.doneOpen ? this.sections()!.done : this.sections()!.done.slice(0, DONE_SHOWN), (entry: WorkEntry, index: number) => {
      this.WorkRow(entry.glyph, true, entry.title, entry.line, 'muted', entry.at, index === 0, true, () => this.open(entry))
    }, (entry: WorkEntry, index: number) => `${index === 0}:${JSON.stringify(entry)}:${this.now}`)
    if (this.sections()!.done.length > DONE_SHOWN) {
      MoreRow({
        label: this.doneOpen ? say('show_fewer') : say('more_tasks', this.sections()!.done.length - DONE_SHOWN),
        expanded: this.doneOpen,
        onTap: () => {
          this.doneOpen = !this.doneOpen;
        }
      })
    }
  }

  @Builder
  Muted(text: string) {
    Text(text)
      .fontSize(Type.rowSub.size)
      .lineHeight(Type.rowSub.line)
      .fontColor(this.colors.textMuted)
      .width('100%')
      .padding({ left: Space.xs, right: Space.xs })
  }

  @Builder
  Page(profile: AgentProfile) {
    Scroll() {
      Column({ space: Space.lg }) {
        this.Head(profile)
        if (this.onHandsCount() > 0) {
          ListGroup({ title: say('on_hands'), count: this.onHandsCount() }) {
            this.OnHands()
          }
        }
        if (this.workState === 'failed') {
          this.Muted(say('agent_work_unavailable'))
          if (this.live().status === 'online') {
            ActionButton({ label: say('retry'), compact: true, onTap: () => this.readWork() })
          }
        } else if (this.work !== null && workEmpty(this.work) && !this.homeActive()) {
          this.Muted(say('agent_work_empty'))
        }
        ForEach(this.groups(), (group: WorkGroup) => {
          ListGroup({ title: group.title, count: group.entries.length }) {
            this.EntryRows(group.entries, false)
          }
        }, (group: WorkGroup) => `${group.key}:${JSON.stringify(group.entries)}:${this.now}:${this.version}`)
        if (this.routines().length > 0) {
          ListGroup({ title: say('routines'), count: this.routines().length }) {
            ForEach(this.routines(), (routine: RoutineSummary, index: number) => {
              RoutineRow({
                routine: routine, first: index === 0, now: this.now,
                onTap: () => {
                  if (this.pathStack !== null) this.pathStack.pushPathByName('routine', routine.id);
                }
              })
            }, (routine: RoutineSummary, index: number) => `${index === 0}:${JSON.stringify(routine)}:${this.now}`)
          }
        }
        if (this.sections() !== null && this.sections()!.done.length > 0) {
          ListGroup({ title: say('recent_done'), count: this.sections()!.done.length }) {
            this.Done()
          }
        }
      }
      .width('100%')
      .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: Space.xxl })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
  }

  build() {
    NavDestination() {
      if (this.profile() === null) {
        EmptyState({ icon: $r('sys.symbol.robot'), title: say('no_saved_agents') })
      } else {
        this.Page(this.profile()!)
      }
    }
    // The name stands under the face, so the bar holds only the back button, as on Android.
    .title(this.profile() !== null ? '' : say('tab_agents'))
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
