import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { RoutineRun, RoutineSummary, routineModeText, runError, runHasDetail, runStatusLabel, runTime, runTone, runUnderWay } from '../model/routines';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { ListGroup, ListRow } from '../common/ListGroup';
import { ActionButton, EmptyState } from '../common/Ui';
import { MarkdownView } from '../common/MarkdownView';
import { SheetBody, sheetOptions } from '../common/Sheet';
import { LOCKED_KEY } from '../platform/AppLock';

@Builder
export function RoutineBuilder(name: string, param: Object) {
  RoutinePage({ routineId: typeof param === 'string' ? param : '' })
}

// Runs read at a time, and again for each earlier page.
const PAGE = 30;

// One routine, as the Android app's RoutineScreen: its full title and how it runs, a run started
// by hand as the main action, its conversation, and its runs, each opening what it left.
@Component
struct RoutinePage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  routineId: string = '';
  @State version: number = 0;
  // null while the first page is on its way or could not be read (failed says which).
  @State runs: RoutineRun[] | null = null;
  @State failed: boolean = false;
  @State more: boolean = false;
  @State older: boolean = false;
  @State starting: boolean = false;
  @State selected: RoutineRun | null = null;
  @State sheetOpen: boolean = false;
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private pathStack: NavPathStack | null = null;
  private gone: boolean = false;
  // What the runs were last read for: the link and the latest run as the summary has it.
  private runsFor: string = '';

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.readLater();
    });
    this.version = session.version;
    this.readLater();
  }

  aboutToDisappear(): void {
    this.gone = true;
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  private routine(): RoutineSummary | null {
    const routines = this.live().routines;
    if (routines === null) return null;
    return routines.find((each: RoutineSummary) => each.id === this.routineId) ?? null;
  }

  private online(): boolean {
    return this.live().status === 'online';
  }

  // The history again whenever its latest run changes, as the summary tells it, or the link does.
  private readLater(): void {
    const routine = this.routine();
    const session = this.live();
    if (routine === null || !this.online()) {
      this.runsFor = '';
      return;
    }
    const latest = routine.lastRun;
    const key = `${session.current}:${session.welcome !== null ? session.welcome.deviceId : ''}:` +
      (latest === null ? '' : `${latest.id}:${latest.status}:${latest.outcome ?? ''}:${latest.finishedAt ?? ''}:${latest.error ?? ''}:${latest.conversationId ?? ''}`);
    if (key === this.runsFor) return;
    this.runsFor = key;
    this.readRuns(key);
  }

  private async readRuns(key: string): Promise<void> {
    const runs = await this.live().routineRuns(this.routineId, null, PAGE);
    if (this.gone || key !== this.runsFor) return;
    this.runs = runs;
    this.failed = runs === null;
    this.more = runs !== null && runs.length === PAGE;
  }

  private retry(): void {
    this.failed = false;
    this.runs = null;
    this.runsFor = '';
    this.readLater();
  }

  private async loadEarlier(): Promise<void> {
    const shown = this.runs;
    if (this.older || shown === null || shown.length === 0) return;
    const key = this.runsFor;
    this.older = true;
    const runs = await this.live().routineRuns(this.routineId, shown[shown.length - 1].createdAt, PAGE);
    this.older = false;
    if (this.gone || key !== this.runsFor || runs === null || this.runs === null) return;
    this.runs = this.runs.concat(runs);
    this.more = runs.length === PAGE;
  }

  // One request at a time: the button stays busy until the computer answers, either way.
  private async start(): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    await this.live().runRoutineNow(this.routineId);
    this.starting = false;
  }

  private async open(conversationId: string): Promise<void> {
    this.sheetOpen = false;
    const id = await this.live().conversationToOpen(conversationId, false);
    if (id !== null && !this.gone && this.pathStack !== null) this.pathStack.pushPathByName('chat', id);
  }

  private tapRun(run: RoutineRun): void {
    if (runHasDetail(run)) {
      this.selected = run;
      this.sheetOpen = true;
    } else if (run.conversationId !== null) {
      this.open(run.conversationId);
    }
  }

  private conversationShown(): string | null {
    const routine = this.routine();
    if (routine === null || routine.conversationId === null) return null;
    return this.live().conversations.has(routine.conversationId) ? routine.conversationId : null;
  }

  @Builder
  Muted(text: string) {
    Text(text)
      .fontSize(Type.rowSub.size)
      .lineHeight(Type.rowSub.line)
      .fontColor(this.colors.textMuted)
      .width('100%')
  }

  @Builder
  RunSheet() {
    SheetBody() {
      if (this.selected !== null) {
        this.Muted(runStatusLabel(this.selected))
        if (runError(this.selected) !== null) {
          Text(runError(this.selected)!)
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
        }
        if (this.selected.result !== null && this.selected.result.length > 0) {
          Column({ space: Space.sm }) {
            Text(say('routine_run_result'))
              .fontSize(Type.rowTitle.size)
              .fontWeight(Type.rowTitle.weight)
              .fontColor(this.colors.text)
            MarkdownView({ text: this.selected.result })
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
        }
        if (this.selected.conversationId !== null) {
          ActionButton({
            label: say('open_conversation'),
            onTap: () => {
              if (this.selected !== null && this.selected.conversationId !== null) this.open(this.selected.conversationId);
            }
          })
        }
      }
    }
  }

  @Builder
  RunRows() {
    ForEach(this.runs ?? [], (run: RoutineRun, index: number) => {
      ListRow({
        title: runTime(run),
        subtitle: runStatusLabel(run),
        subtitleTone: runTone(run) === 'success' ? 'muted' : runTone(run),
        first: index === 0,
        onTap: runHasDetail(run) || run.conversationId !== null ? () => this.tapRun(run) : null
      })
    }, (run: RoutineRun, index: number) => `${index === 0}:${JSON.stringify(run)}`)
  }

  @Builder
  Page() {
    Scroll() {
      Column({ space: Space.lg }) {
        if (this.routine() !== null) {
          // The bar cuts a long title: it is read in full, wrapping, at the top of the page.
          Text(this.routine()!.title)
            .fontSize(Type.detailTitle.size)
            .lineHeight(Type.detailTitle.line)
            .fontWeight(Type.detailTitle.weight)
            .fontColor(this.colors.text)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
          // The main action; the computer refuses one while the last run is still going, so it is not offered then.
          if (this.online() && this.live().canRunRoutines()) {
            ActionButton({
              label: say('routine_run_once'), kind: 'primary', busy: this.starting, disabled: runUnderWay(this.routine()!.lastRun),
              onTap: () => this.start()
            })
          }
          if (this.conversationShown() !== null) {
            ActionButton({ label: say('open_conversation'), onTap: () => this.open(this.conversationShown()!) })
          }
          if (this.online() && this.runs === null && !this.failed) {
            this.Muted(say('routine_loading_runs'))
          }
        } else if (this.online()) {
          this.Muted(say('routine_unavailable'))
        }
        if (this.failed) {
          this.Muted(say('routine_runs_failed'))
          ActionButton({ label: say('retry'), compact: true, onTap: () => this.retry() })
        }
        if (this.runs !== null && this.runs.length === 0) {
          EmptyState({ icon: $r('sys.symbol.clock'), title: say('routine_no_runs') })
        }
        if (this.runs !== null && this.runs.length > 0) {
          ListGroup({ title: say('routine_run_history') }) {
            this.RunRows()
          }
        }
        if (this.more) {
          ActionButton({ label: say('routine_earlier_runs'), busy: this.older, onTap: () => this.loadEarlier() })
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: Space.xxl })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .bindSheet(this.sheetOpen && !this.locked, this.RunSheet(), sheetOptions(this.selected !== null ? runTime(this.selected) : '', this.colors, true, () => {
      this.sheetOpen = false;
    }))
  }

  build() {
    NavDestination() {
      this.Page()
    }
    .title(this.routine() !== null ? { main: say('routines'), sub: routineModeText(this.routine()!) } : say('routines'))
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
