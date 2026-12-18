import { PALETTE_KEY, Space, Type, currentColors } from '../common/Theme';
import { MOTION_KEY } from '../common/Motion';
import { PaletteColors } from '../model/palettes';
import { Todo } from '../model/chat';

// The agent's steps for a turn (步骤, never 待办: progress it replaces at will), each with how far it
// is: done ticked and struck through, the one under way read as the agent words it then, the rest
// as rings.
@Component
export struct StepsList {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) motion: boolean = true;
  @Prop todos: Todo[] = [];

  build() {
    Column({ space: Space.sm }) {
      ForEach(this.todos, (todo: Todo) => {
        Row({ space: Space.sm }) {
          SymbolGlyph(todo.status === 'completed' ? $r('sys.symbol.checkmark_circle') : todo.status === 'in_progress' ? $r('sys.symbol.dot_circle') : $r('sys.symbol.circle_dashed'))
            .fontSize(15)
            .symbolEffect(new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP), this.motion && todo.status === 'completed' ? 1 : -1)
            .fontColor([todo.status === 'completed' ? this.colors.success : todo.status === 'in_progress' ? this.colors.running : this.colors.text3])
          Text(todo.status === 'in_progress' && todo.activeForm !== null ? todo.activeForm : todo.content)
            .fontSize(Type.rowSub.size + 1)
            .lineHeight(Type.rowTitle.line)
            .fontColor(todo.status === 'completed' ? this.colors.text3 : this.colors.text)
            .decoration({ type: todo.status === 'completed' ? TextDecorationType.LineThrough : TextDecorationType.None })
            .layoutWeight(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
      }, (todo: Todo, index: number) => `${index}:${todo.status}:${todo.content}:${todo.activeForm ?? ''}`)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }
}
