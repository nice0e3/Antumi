import { RoutineSummary, routineModeText, runAt, runStatusLabel, runTone } from '../model/routines';
import { ago } from '../model/conversation';
import { ListRow } from './ListGroup';

// A routine in a list, as the Android app's routine-row.tsx: how its latest run went, or how it
// runs where it has not yet, opening its page.
@Component
export struct RoutineRow {
  @Prop routine: RoutineSummary;
  @Prop first: boolean = false;
  @Prop now: number = Date.now();
  onTap: () => void = () => {};

  build() {
    ListRow({
      icon: $r('sys.symbol.clock'),
      title: this.routine.title,
      subtitle: this.routine.lastRun !== null ? runStatusLabel(this.routine.lastRun) : routineModeText(this.routine),
      subtitleTone: this.routine.lastRun !== null ? runTone(this.routine.lastRun) : 'muted',
      value: this.routine.lastRun !== null ? ago(runAt(this.routine.lastRun), this.now) : '',
      chevron: true,
      first: this.first,
      onTap: () => this.onTap()
    })
  }
}
