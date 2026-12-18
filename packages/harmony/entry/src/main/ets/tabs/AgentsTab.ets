import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { AgentActivity, AgentProfile, agentActivity, agentLine, listedAgents } from '../model/agents';
import { RoutineSummary } from '../model/routines';
import { agentName, ago } from '../model/conversation';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { ListGroup, RowDivider } from '../common/ListGroup';
import { LinkBanner, TabTitle, TabRefresh } from '../common/TabPage';
import { EmptyState, SectionLabel, agentMark, markTint, hasAgentMark } from '../common/Ui';
import { RingedAvatar } from '../common/AgentFace';
import { RoutineRow } from '../common/RoutineRow';
import { tap } from '../platform/Haptics';

// Room under the last row for the needs-you bar floating over it.
const BOTTOM_ROOM = 44 + Space.sm + Space.lg;
const AVATAR = 40;
// Where an agent row's text starts: its padding, the face and the gap after it.
const AGENT_TEXT_INSET = 12 + AVATAR + Space.md;
const TILE = 56;

// The 智能体 tab, as the Android app's AgentsScreen: the computer's saved agents with what each is
// doing, its routines, and the agents ready to start a one-off conversation with. Setting agents up
// stays on the computer.
@Component
export struct AgentsTab {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  // Whether the tab is what the user sees: rings turn and ready agents are read only then.
  @Prop @Watch('readyLater') shown: boolean = true;
  pathStack: NavPathStack = new NavPathStack();
  @State version: number = 0;
  @State now: number = Date.now();
  @State ready: string[] = [];
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private clock: number = -1;
  // What the ready agents were last read for: the link, and which agents are turned off.
  private readyFor: string = '';
  private activities: Map<string, AgentActivity | null> = new Map<string, AgentActivity | null>();
  private activitiesAt: number = -1;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.readyLater();
    });
    this.version = session.version;
    this.clock = setInterval(() => {
      if (this.shown) this.now = Date.now();
    }, 60000);
    this.readyLater();
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
    clearInterval(this.clock);
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  // Read again whenever the link or the agents turned off change, while the tab is seen.
  readyLater(): void {
    const session = this.live();
    if (!this.shown) return;
    if (session.status !== 'online' || !session.canOperate()) {
      this.readyFor = '';
      this.ready = [];
      return;
    }
    const key = `${session.current}:${session.welcome !== null ? session.welcome.deviceId : ''}:${(session.disabledAgents ?? ['?']).join(',')}:${session.providers.length}`;
    if (key === this.readyFor) return;
    this.readyFor = key;
    this.loadReady(key);
  }

  private async loadReady(key: string): Promise<void> {
    const ready = await this.live().readyAgents();
    if (key === this.readyFor) this.ready = ready ?? [];
  }

  private listed(): AgentProfile[] {
    const agents = this.live().agents;
    return agents === null ? [] : listedAgents(agents);
  }

  private routines(): RoutineSummary[] {
    return this.live().routines ?? [];
  }

  private unsupported(): boolean {
    return this.live().welcome !== null && !this.live().agentsSupported();
  }

  // Worked out once per change of the session, however often the rows read it.
  private activityOf(profile: AgentProfile): AgentActivity | null {
    if (this.activitiesAt !== this.version) {
      this.activities = new Map<string, AgentActivity | null>();
      this.activitiesAt = this.version;
    }
    if (!this.activities.has(profile.id)) this.activities.set(profile.id, agentActivity(profile.id, this.live().conversations.values()));
    return this.activities.get(profile.id) ?? null;
  }

  private lineColor(activity: AgentActivity | null): string {
    if (activity === null) return this.colors.textMuted;
    if (activity.status === 'waiting') return this.colors.waiting;
    if (activity.status === 'running') return this.colors.running;
    return this.colors.text3;
  }

  private ringOf(activity: AgentActivity | null): string {
    return activity !== null && (activity.status === 'waiting' || activity.status === 'running') ? activity.status : '';
  }

  private rowKey(profile: AgentProfile, index: number): string {
    const activity = this.activityOf(profile);
    return `${index === 0}:${profile.id}:${profile.updatedAt}:${activity !== null ? `${activity.status}:${activity.count}:${activity.at}:${agentLine(profile, activity, '')}` : ''}:${this.now}:${this.shown}`;
  }

  @Builder
  AgentRow(profile: AgentProfile, first: boolean) {
    Column() {
      RowDivider(first, AGENT_TEXT_INSET, this.colors.border)
      Row({ space: Space.md }) {
        RingedAvatar({
          agent: profile.agent, faceId: profile.id, mascot: profile.avatar !== null ? profile.avatar.mascot : '',
          color: profile.avatar !== null ? profile.avatar.color : '', side: AVATAR, status: this.ringOf(this.activityOf(profile)), animate: this.shown
        })
        Column({ space: 2 }) {
          Row({ space: Space.sm }) {
            Text(profile.name)
              .fontSize(Type.rowTitle.size)
              .lineHeight(Type.rowTitle.line)
              .fontWeight(Type.rowTitle.weight)
              .fontColor(this.colors.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            if (this.activityOf(profile) !== null) {
              Text(ago(this.activityOf(profile)!.at, this.now))
                .fontSize(Type.meta.size)
                .fontColor(this.colors.text3)
            }
          }
          .width('100%')
          Text(agentLine(profile, this.activityOf(profile), agentName(profile.agent)))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontWeight(this.activityOf(profile) !== null && this.activityOf(profile)!.status !== 'idle' ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.lineColor(this.activityOf(profile)))
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
      }
      .width('100%')
      .constraintSize({ minHeight: 64 })
      .padding({ left: 12, right: 14, top: 10, bottom: 10 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .accessibilityText(`${profile.name} · ${agentLine(profile, this.activityOf(profile), agentName(profile.agent))}`)
    .onClick(() => {
      tap();
      this.pathStack.pushPathByName('agent', profile.id);
    })
  }

  @Builder
  AgentRows() {
    ForEach(this.listed(), (profile: AgentProfile, index: number) => {
      this.AgentRow(profile, index === 0)
    }, (profile: AgentProfile, index: number) => this.rowKey(profile, index))
  }

  @Builder
  RoutineRows() {
    ForEach(this.routines(), (routine: RoutineSummary, index: number) => {
      RoutineRow({
        routine: routine, first: index === 0, now: this.now, onTap: () => this.pathStack.pushPathByName('routine', routine.id)
      })
    }, (routine: RoutineSummary, index: number) => `${index === 0}:${JSON.stringify(routine)}:${this.now}`)
  }

  // The agents the computer has ready, each opening the new-conversation page with it picked. Its
  // mark alone: the names run long, and the page it opens says which it is.
  @Builder
  DirectAgents() {
    Column({ space: 6 }) {
      Row({ space: Space.sm }) {
        SectionLabel({ title: say('direct_agents') })
        Text(say('direct_agents_note'))
          .fontSize(Type.meta.size)
          .fontColor(this.colors.text3)
      }
      .width('100%')
      .padding({ left: Space.md, right: Space.md })
      Scroll() {
        Row({ space: Space.sm }) {
          ForEach(this.ready, (agent: string) => {
            Column() {
              if (hasAgentMark(agent)) {
                Image(agentMark(agent))
                  .width(24)
                  .height(24)
                  .objectFit(ImageFit.Contain)
                  .fillColor(markTint(agent, this.colors.text))
                  .draggable(false)
              } else {
                Text(agent.slice(0, 1).toUpperCase())
                  .fontSize(18)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.colors.text)
              }
            }
            .width(TILE)
            .height(TILE)
            .borderRadius(Radius.group)
            .justifyContent(FlexAlign.Center)
            .stateStyles({ pressed: { .backgroundColor(this.colors.raised) }, normal: { .backgroundColor(this.colors.surface) } })
            .accessibilityGroup(true)
            .accessibilityText(`${say('new_conversation')} · ${agentName(agent)}`)
            .onClick(() => {
              tap();
              this.pathStack.pushPathByName('new', agent);
            })
          }, (agent: string) => agent)
        }
        .padding({ left: Space.inset, right: Space.inset })
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%')
      .margin({ left: -Space.inset, right: -Space.inset })
      .align(Alignment.Start)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  private reconnect(): void {
    const session = this.live();
    if (session.status === 'online') session.refresh();
    else if (session.current !== null) session.connect(session.current);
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

  build() {
    TabRefresh({ pulls: this.live().status === 'online', refresh: () => this.live().refresh() }) {
      Scroll() {
        Column({ space: Space.lg }) {
          TabTitle({ title: say('tab_agents'), note: this.listed().length > 0 ? say('agents_note', this.listed().length) : '' })
          LinkBanner({
            status: this.live().status,
            onRetry: () => this.reconnect(),
            onPair: () => this.pathStack.pushPathByName('pair', '')
          })
          if (this.unsupported()) {
            this.Muted(say('agents_unsupported'))
          } else if (this.live().agents === null) {
            this.Muted(say('loading_agents'))
          } else if (this.listed().length === 0) {
            EmptyState({ icon: $r('sys.symbol.robot'), title: say('no_saved_agents') })
          } else {
            ListGroup() {
              this.AgentRows()
            }
          }
          if (this.routines().length > 0) {
            ListGroup({ title: say('routines'), count: this.routines().length }) {
              this.RoutineRows()
            }
          }
          if (this.live().status === 'online' && this.live().canOperate() && this.ready.length > 0) {
            this.DirectAgents()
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
