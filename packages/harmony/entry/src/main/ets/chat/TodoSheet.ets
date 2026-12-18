import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { Segmented, SectionLabel } from '../common/Ui';
import { PaletteColors } from '../model/palettes';
import { TodoCheck, TodoEntry, TodoGroup, TodoSection, TodoView, doneTodoCount, openSections, openTodoCount, todoGroupDone, todoView } from '../model/todos';
import { say } from '../model/words';
import { tap } from '../platform/Haptics';

// The conversation's to-dos, as the Android app's to-do panel: what is left and what is ticked, a
// side at a time. The open side is split by whose move it is (需要你, then Agent 可做), groups as plain
// sub-headings with no whole-group tick, since a group can sit in both sections; an Agent 可做 item
// can be handed to the agent. The done side lists by group, with a group's tick only once all of it
// is done. Adding, editing and removing stay on the computer.
@Component
export struct TodoSheet {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop groups: TodoGroup[] = [];
  // A phone that operates ticks; one that only views reads.
  @Prop tickable: boolean = false;
  // This phone writes to the conversation, so an item can be handed over through its composer.
  @Prop handsOver: boolean = false;
  onTick: (check: TodoCheck) => void = () => {};
  onHandOver: (text: string) => void = () => {};
  @State side: string = 'open';

  @Builder
  Box(done: boolean, label: string, small: boolean, action: () => void) {
    Checkbox({ name: label })
      .select(done)
      .selectedColor(this.colors.accent)
      .width(small ? 18 : 20)
      .height(small ? 18 : 20)
      .enabled(this.tickable)
      .opacity(this.tickable ? 1 : 0.5)
      .accessibilityText(label)
      .onChange((value: boolean) => {
        if (value === done) return;
        tap();
        action();
      })
  }

  @Builder
  Item(group: TodoGroup, item: TodoEntry, handOver: boolean) {
    Row({ space: Space.md }) {
      this.Box(item.done, item.done ? say('todos_mark_undone') : say('todos_mark_done'), true, () => {
        this.onTick({ groupId: group.id, itemId: item.id, done: !item.done });
      })
      Text(item.text)
        .fontSize(Type.rowSub.size + 1)
        .lineHeight(Type.rowTitle.line)
        .fontColor(item.done ? this.colors.text3 : this.colors.text)
        .decoration({ type: item.done ? TextDecorationType.LineThrough : TextDecorationType.None })
        .layoutWeight(1)
      if (handOver) {
        Text($r('app.string.todo_hand_over'))
          .fontSize(Type.meta.size)
          .fontWeight(600)
          .fontColor(this.colors.accent)
          .padding({ left: Space.sm, right: Space.sm, top: 2, bottom: 2 })
          .borderRadius(Radius.pill)
          .backgroundColor(this.colors.raised)
          .accessibilityText(say('todo_hand_over_item', item.text))
          .onClick(() => {
            tap();
            this.onHandOver(item.text);
          })
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding({ left: Space.xs })
    .opacity(item.done ? 0.75 : 1)
  }

  @Builder
  GroupHeading(group: TodoGroup, muted: boolean) {
    Column({ space: 1 }) {
      Text(group.title)
        .fontSize(Type.rowSub.size + 1)
        .fontWeight(600)
        .fontColor(muted ? this.colors.text3 : this.colors.text)
      if (group.note !== null && group.note.length > 0) {
        Text(group.note)
          .fontSize(Type.meta.size)
          .lineHeight(Type.meta.line)
          .fontColor(this.colors.textMuted)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .layoutWeight(1)
  }

  @Builder
  Section(section: TodoSection) {
    Column({ space: Space.xs }) {
      Row() {
        SectionLabel({ title: section.owner === 'agent' ? say('todos_agent_can_do') : say('todos_needs_you'), count: section.count })
      }
      .padding({ left: Space.md, right: Space.md })
      Column({ space: Space.md }) {
        ForEach(section.views, (view: TodoView) => {
          Column({ space: Space.sm }) {
            Row() {
              this.GroupHeading(view.group, false)
            }
            .width('100%')
            ForEach(view.items, (item: TodoEntry) => {
              this.Item(view.group, item, section.owner === 'agent' && this.tickable && this.handsOver)
            }, (item: TodoEntry) => `${item.id}:${item.done}`)
          }
          .width('100%')
        }, (view: TodoView) => `${section.owner}:${view.group.id}:${view.items.map((item: TodoEntry) => item.id).join(',')}`)
      }
      .width('100%')
      .padding(14)
      .borderRadius(Radius.group)
      .backgroundColor(this.colors.surface)
    }
    .width('100%')
  }

  @Builder
  DoneGroup(view: TodoView) {
    Column({ space: Space.md }) {
      Row({ space: Space.md }) {
        if (todoGroupDone(view.group)) {
          this.Box(true, say('todo_group_mark_undone', view.group.title), false, () => {
            this.onTick({ groupId: view.group.id, itemId: null, done: false });
          })
        }
        this.GroupHeading(view.group, true)
        Text(`${view.group.items.filter((item: TodoEntry) => item.done).length}/${view.group.items.length}`)
          .fontSize(Type.meta.size)
          .fontColor(this.colors.text3)
      }
      .width('100%')
      // Beside the title, not the middle of a title and its note.
      .alignItems(VerticalAlign.Top)
      ForEach(view.items, (item: TodoEntry) => {
        this.Item(view.group, item, false)
      }, (item: TodoEntry) => `${item.id}:${item.done}`)
    }
    .width('100%')
    .padding(14)
    .borderRadius(Radius.group)
    .backgroundColor(this.colors.surface)
  }

  build() {
    Scroll() {
      Column({ space: Space.md }) {
        Segmented({
          values: ['open', 'done'], labels: [say('todos_side_open', openTodoCount(this.groups)), say('todos_side_done', doneTodoCount(this.groups))],
          picked: this.side, wide: true, onPick: (value: string) => {
            this.side = value;
          }
        })
        if (!this.tickable) {
          Text($r('app.string.todos_view_only'))
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .width('100%')
        }
        if (this.groups.length === 0) {
          Text($r('app.string.todos_empty'))
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .width('100%')
        } else if (this.side === 'open' && openSections(this.groups).length === 0) {
          Text($r('app.string.todos_none_left'))
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .textAlign(TextAlign.Center)
            .width('100%')
        } else if (this.side === 'done' && todoView(this.groups, 'done').length === 0) {
          Text($r('app.string.todos_none_done'))
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .textAlign(TextAlign.Center)
            .width('100%')
        }
        if (this.side === 'open') {
          ForEach(openSections(this.groups), (section: TodoSection) => {
            this.Section(section)
          }, (section: TodoSection) => `${section.owner}:${section.views.map((view: TodoView) => `${view.group.id}/${view.items.map((item: TodoEntry) => `${item.id}${item.done ? 1 : 0}`).join(',')}`).join(';')}`)
        } else {
          ForEach(todoView(this.groups, 'done'), (view: TodoView) => {
            this.DoneGroup(view)
          }, (view: TodoView) => `done:${view.group.id}:${view.group.items.map((item: TodoEntry) => item.done ? '1' : '0').join('')}`)
        }
        Text($r('app.string.todos_edit_on_computer'))
          .fontSize(Type.rowSub.size)
          .fontColor(this.colors.textMuted)
          .textAlign(TextAlign.Center)
          .width('100%')
      }
      .width('100%')
      .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .backgroundColor(this.colors.bg)
  }
}
