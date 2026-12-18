import { PALETTE_KEY, Space, currentColors } from '../common/Theme';
import { Chip } from '../common/Ui';
import { SheetBody, sheetOptions } from '../common/Sheet';
import { LOCKED_KEY } from '../platform/AppLock';
import { KEYBOARD_KEY, WINDOW_KEY, windowRoom } from '../platform/Keyboard';
import { BackgroundWork } from '../model/background';
import { Todo } from '../model/chat';
import { windowCrowded } from '../model/dock-fold';
import { PaletteColors } from '../model/palettes';
import { TodoCheck, TodoGroup, addCheck, checklistDone, currentStep, todoChipValue, withChecks } from '../model/todos';
import { say } from '../model/words';
import { BackgroundSheet } from './BackgroundSheet';
import { StepsList } from './Steps';
import { TodoSheet } from './TodoSheet';

// What the conversation has going besides the chat, a chip each, in a row right above the composer
// (the Android app's composer-chips): its to-dos (counting only what falls to the user), what the
// agent left running in the background, and the agent's steps while it works. The row is there
// only while one of them has something, and gives way when the keyboard leaves too little room.
// Each chip opens its sheet. A tick shows at once and then follows the computer's answer.
@Component
export struct ComposerChips {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @StorageProp(KEYBOARD_KEY) keyboard: number = 0;
  @StorageProp(WINDOW_KEY) windowHeight: number = 0;
  // The to-dos as the computer last said; none where it does not show them to phones.
  @Prop groups: TodoGroup[] = [];
  // The agent's steps, only while the turn runs and some remain.
  @Prop steps: Todo[] = [];
  @Prop work: BackgroundWork[] = [];
  @Prop now: number = 0;
  @Prop stoppable: boolean = false;
  @Prop stopping: string[] = [];
  @Prop tickable: boolean = false;
  @Prop handsOver: boolean = false;
  onTick: (check: TodoCheck) => Promise<void> = async () => {};
  onStop: (work: BackgroundWork) => void = () => {};
  onHandOver: (text: string) => void = () => {};
  // Which sheet is open: todos, background, steps or ''.
  @State open: string = '';
  @State checks: TodoCheck[] = [];

  private shownGroups(): TodoGroup[] {
    return withChecks(this.groups, this.checks);
  }

  private async tick(check: TodoCheck): Promise<void> {
    this.checks = addCheck(this.checks, check);
    await this.onTick(check);
    this.checks = this.checks.filter((each: TodoCheck) => !(each.groupId === check.groupId && each.itemId === check.itemId && each.done === check.done));
  }

  private shows(): boolean {
    return !windowCrowded(this.keyboard, windowRoom(this.windowHeight)) && (this.groups.length > 0 || this.work.length > 0 || this.steps.length > 0);
  }

  private stepValue(): string {
    const step = currentStep(this.steps);
    const count = `${checklistDone(this.steps)}/${this.steps.length}`;
    return step !== null ? `${count} · ${step}` : count;
  }

  private stepSpoken(): string {
    const step = currentStep(this.steps);
    return step !== null ? say('steps_chip_step', checklistDone(this.steps), this.steps.length, step) : say('steps_chip_label', checklistDone(this.steps), this.steps.length);
  }

  @Builder
  TodosContent() {
    TodoSheet({
      groups: this.shownGroups(), tickable: this.tickable, handsOver: this.handsOver,
      onTick: (check: TodoCheck) => {
        this.tick(check);
      },
      onHandOver: (text: string) => {
        this.open = '';
        this.onHandOver(text);
      }
    })
  }

  @Builder
  BackgroundContent() {
    BackgroundSheet({ work: this.work, now: this.now, stoppable: this.stoppable, stopping: this.stopping, onStop: (work: BackgroundWork) => this.onStop(work) })
  }

  @Builder
  StepsContent() {
    // Fitted to the steps, as the sheet is: at the sheet's height four steps sat atop an empty page.
    SheetBody() {
      Column() {
        StepsList({ todos: this.steps })
      }
      .width('100%')
      .padding(14)
      .borderRadius(16)
      .backgroundColor(this.colors.surface)
    }
  }

  build() {
    if (this.shows()) {
      Row({ space: 6 }) {
        if (this.groups.length > 0) {
          Row() {
            Chip({ icon: $r('sys.symbol.checkmark_square_on_square'), label: say('todos_panel_title'), value: todoChipValue(this.shownGroups()), onTap: () => {
              this.open = 'todos';
            } })
          }
          .flexShrink(0)
          .bindSheet(this.open === 'todos' && !this.locked, this.TodosContent(), sheetOptions($r('app.string.todos_panel_title'), this.colors, true, () => {
            this.open = '';
          }))
        }
        if (this.work.length > 0) {
          Row() {
            Chip({ icon: $r('sys.symbol.clock'), label: say('background_chip'), value: String(this.work.length), onTap: () => {
              this.open = 'background';
            } })
          }
          .flexShrink(0)
          .bindSheet(this.open === 'background' && !this.locked, this.BackgroundContent(), sheetOptions($r('app.string.background_list_title'), this.colors, false, () => {
            this.open = '';
          }))
        }
        if (this.steps.length > 0) {
          Row() {
            Chip({ icon: $r('sys.symbol.list_bullet'), value: this.stepValue(), spoken: this.stepSpoken(), onTap: () => {
              this.open = 'steps';
            } })
          }
          .flexShrink(1)
          .bindSheet(this.open === 'steps' && !this.locked, this.StepsContent(), sheetOptions($r('app.string.steps_title'), this.colors, false, () => {
            this.open = '';
          }))
        }
      }
      .width('100%')
      .padding({ left: Space.xs, right: Space.xs })
      .clip(true)
    }
  }
}
