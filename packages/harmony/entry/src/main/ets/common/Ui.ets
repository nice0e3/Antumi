import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { MOTION_KEY } from './Motion';
import { PaletteColors } from '../model/palettes';
import { tap } from '../platform/Haptics';
import { say } from '../model/words';

// The pieces every page is built of, as the Android app's components/ui.tsx has them: content
// first, the accent for what is primary or selected, colour for state with a word or a mark beside
// it. Grouped rows are in ListGroup.ets, sheets in Sheet.ets, the status marks in StatusGlyph.ets.

// The older text sizes, as the Android app keeps them beside its type scale (Theme.ets's Type) for
// the pages not yet moved to it.
export class TypeSize {
  static readonly largeTitle: number = 24;
  static readonly title: number = 16;
  static readonly body: number = 16;
  static readonly rowTitle: number = 15;
  static readonly secondary: number = 14;
  static readonly caption: number = 13;
  static readonly micro: number = 12;
}

// The agents whose marks ship as the app's media (resources/base/media/agent_<id>.svg). TRAE's is
// Simple Icons 16.39.0's, as the desktop's (the drawing is CC0; the logo is ByteDance's trademark);
// omp's is assets/icon.svg in can1357/oh-my-pi, in one colour, as the desktop's; Hermes Agent's is
// the desktop's monogram. WorkBuddy's is its own logo (assets.workbuddy.cn), in its own colours, as the desktop's.
const MARKED: string[] = ['claude', 'codex', 'cursor', 'opencode', 'pi', 'dsh', 'antigravity', 'zcode', 'kimi', 'gemini', 'codebuddy', 'codearts', 'trae', 'omp', 'hermes', 'workbuddy', 'mcode', 'qoder', 'qodercn', 'kiro'];
// Marks drawn in their own colours rather than the text's.
const CLAUDE_ORANGE = '#D97757';
const COLOURED: string[] = ['dsh', 'antigravity', 'gemini', 'codebuddy', 'codearts', 'workbuddy'];

export function agentMark(agent: string): Resource {
  if (agent === 'claude') return $r('app.media.agent_claude');
  if (agent === 'codex') return $r('app.media.agent_codex');
  if (agent === 'cursor') return $r('app.media.agent_cursor');
  if (agent === 'opencode') return $r('app.media.agent_opencode');
  if (agent === 'pi') return $r('app.media.agent_pi');
  if (agent === 'dsh') return $r('app.media.agent_dsh');
  if (agent === 'antigravity') return $r('app.media.agent_antigravity');
  if (agent === 'zcode') return $r('app.media.agent_zcode');
  if (agent === 'kimi') return $r('app.media.agent_kimi');
  if (agent === 'gemini') return $r('app.media.agent_gemini');
  if (agent === 'codebuddy') return $r('app.media.agent_codebuddy');
  if (agent === 'trae') return $r('app.media.agent_trae');
  if (agent === 'omp') return $r('app.media.agent_omp');
  if (agent === 'hermes') return $r('app.media.agent_hermes');
  if (agent === 'mcode') return $r('app.media.agent_mcode');
  if (agent === 'workbuddy') return $r('app.media.agent_workbuddy');
  if (agent === 'qoder') return $r('app.media.agent_qoder');
  if (agent === 'qodercn') return $r('app.media.agent_qodercn');
  if (agent === 'kiro') return $r('app.media.agent_kiro');
  return $r('app.media.agent_codearts');
}

export function hasAgentMark(agent: string): boolean {
  return MARKED.indexOf(agent) >= 0;
}

function colouredMark(agent: string): boolean {
  return COLOURED.indexOf(agent) >= 0;
}

// What a mark is tinted: none for one in its own colours, Claude's orange for Claude's (as Android's
// agent-mark.tsx), else the colour of the text around it. ArkUI drops an SVG's own fill on a
// one-colour mark, so the orange is a tint here rather than in the file.
export function markTint(agent: string, text: ResourceColor): ResourceColor | undefined {
  if (colouredMark(agent)) return undefined;
  return agent === 'claude' ? CLAUDE_ORANGE : text;
}

// An agent's mark on a soft disc, with a corner dot for what it is doing: waiting, running, failed
// or nothing (''). While it runs, a ring in the running colour breathes around the disc, the one
// loop DESIGN.md keeps for work in progress; with motion off the ring stays, still.
@Component
export struct AgentAvatar {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) @Watch('breathe') motion: boolean = true;
  @Prop agent: string = '';
  @Prop side: number = 40;
  @Prop @Watch('breathe') status: string = '';
  @State private breath: number = 0;

  private dot(): string {
    if (this.status === 'waiting') return this.colors.waiting;
    if (this.status === 'running') return this.colors.running;
    if (this.status === 'failed') return this.colors.danger;
    return '';
  }

  // A zero-length animation to 0 takes over from the loop and ends it.
  breathe(): void {
    if (this.status !== 'running' || !this.motion) {
      this.getUIContext().animateTo({ duration: 0 }, () => {
        this.breath = 0;
      });
      return;
    }
    this.breath = 0;
    this.getUIContext().animateTo({ duration: 1400, curve: Curve.EaseInOut, iterations: -1, playMode: PlayMode.Alternate }, () => {
      this.breath = 1;
    });
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      if (this.status === 'running') {
        Column()
          .width(this.side + 6)
          .height(this.side + 6)
          .borderRadius((this.side + 6) / 2)
          .border({ width: 1.5, color: this.colors.running })
          .opacity(this.motion ? 0.25 + 0.45 * this.breath : 0.5)
          .scale({ x: 1 + 0.06 * this.breath, y: 1 + 0.06 * this.breath })
          .position({ x: -3, y: -3 })
          .onAppear(() => this.breathe())
      }
      Column() {
        if (hasAgentMark(this.agent)) {
          Image(agentMark(this.agent))
            .width(this.side * 0.5)
            .height(this.side * 0.5)
            .objectFit(ImageFit.Contain)
            .fillColor(markTint(this.agent, this.colors.text))
            .draggable(false)
        } else {
          Text(this.agent.slice(0, 1).toUpperCase())
            .fontSize(this.side * 0.4)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.textMuted)
        }
      }
      .width(this.side)
      .height(this.side)
      .borderRadius(this.side / 2)
      .backgroundColor(this.colors.raised)
      .justifyContent(FlexAlign.Center)
      if (this.dot().length > 0) {
        Column()
          .width(13)
          .height(13)
          .borderRadius(6.5)
          .backgroundColor(this.dot())
          .border({ width: 2.5, color: this.colors.surface })
          .offset({ x: 1, y: 1 })
      }
    }
    .width(this.side)
    .height(this.side)
    .accessibilityLevel('no')
  }
}

// An agent's mark on a small tile, ahead of its name in a row's meta line.
@Component
export struct AgentTile {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop agent: string = '';

  build() {
    Column() {
      if (hasAgentMark(this.agent)) {
        Image(agentMark(this.agent))
          .width(9)
          .height(9)
          .objectFit(ImageFit.Contain)
          .fillColor(markTint(this.agent, this.colors.textMuted))
          .draggable(false)
      } else {
        Text(this.agent.slice(0, 1).toUpperCase())
          .fontSize(8)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.colors.textMuted)
      }
    }
    .width(14)
    .height(14)
    .borderRadius(4)
    .backgroundColor(this.colors.raised)
    .justifyContent(FlexAlign.Center)
    .accessibilityLevel('no')
  }
}

// What a group of rows is called, small and muted: 「等你 · 2」.
@Component
export struct SectionLabel {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop title: string = '';
  @Prop count: number = -1;

  build() {
    Text(this.count >= 0 ? `${this.title} · ${this.count}` : this.title)
      .fontSize(Type.sectionLabel.size)
      .lineHeight(Type.sectionLabel.line)
      .fontWeight(Type.sectionLabel.weight)
      .fontColor(this.colors.text3)
      .maxLines(1)
      .layoutWeight(1)
  }
}

// A state as a small pill: a dot and a word in the state's colour, on its soft tint.
@Component
export struct StatusPill {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop label: string = '';
  // waiting, running, success or neutral
  @Prop tone: string = 'neutral';

  private color(): string {
    if (this.tone === 'waiting') return this.colors.waiting;
    if (this.tone === 'running') return this.colors.running;
    if (this.tone === 'success') return this.colors.success;
    return this.colors.textMuted;
  }

  private tint(): string {
    if (this.tone === 'waiting') return this.colors.waitingSoft;
    if (this.tone === 'running') return this.colors.runningSoft;
    return this.colors.raised;
  }

  build() {
    Row({ space: 6 }) {
      Column()
        .width(6)
        .height(6)
        .borderRadius(3)
        .backgroundColor(this.color())
      Text(this.label)
        .fontSize(TypeSize.micro)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.color())
    }
    .padding({ left: 10, right: 10, top: 5, bottom: 5 })
    .borderRadius(Radius.pill)
    .backgroundColor(this.tint())
    .accessibilityGroup(true)
  }
}

// A round 36 vp control on the raised fill, as header actions are.
@Component
export struct IconButton {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) motion: boolean = true;
  icon: Resource = $r('sys.symbol.plus');
  label: string = '';
  // plain or accent
  @Prop tone: string = 'plain';
  onTap: () => void = () => {};

  build() {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(this.icon)
        .fontSize(20)
        .fontColor([this.tone === 'accent' ? this.colors.primaryText : this.colors.text])
    }
    .width(36)
    .height(36)
    .backgroundColor(this.tone === 'accent' ? this.colors.primary : this.colors.raised)
    .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT } : null)
    .accessibilityText(this.label)
    .onClick(() => {
      tap();
      this.onTap();
    })
  }
}

// A page's button: primary is the main action; brand the same in the accent, for what sends the
// user's words; secondary on the raised fill; ghost a link in the accent; danger for what destroys.
@Component
export struct ActionButton {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) motion: boolean = true;
  @Prop label: string = '';
  @Prop kind: string = 'secondary';
  @Prop disabled: boolean = false;
  @Prop busy: boolean = false;
  // Its label's width at 36 vp, as a banner's button, rather than the full width.
  @Prop compact: boolean = false;
  // A symbol before the label, as Android's Button takes an icon; none by default.
  icon: Resource | null = null;
  onTap: () => void = () => {};

  private ink(): string {
    if (this.kind === 'primary') return this.colors.primaryText;
    if (this.kind === 'brand') return this.colors.accentText;
    if (this.kind === 'danger') return this.colors.danger;
    if (this.kind === 'ghost') return this.colors.accent;
    return this.colors.text;
  }

  private ground(): ResourceColor {
    if (this.kind === 'primary') return this.colors.primary;
    if (this.kind === 'brand') return this.colors.accent;
    if (this.kind === 'ghost') return Color.Transparent;
    return this.colors.raised;
  }

  build() {
    Button({ type: ButtonType.Normal }) {
      if (this.busy) {
        LoadingProgress()
          .width(22)
          .height(22)
          .color(this.ink())
      } else {
        Row({ space: 6 }) {
          if (this.icon !== null) {
            SymbolGlyph(this.icon)
              .fontSize(18)
              .fontColor([this.ink()])
          }
          Text(this.label)
            .fontSize(15)
            .lineHeight(20)
            .fontWeight(600)
            .fontColor(this.ink())
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1)
        }
      }
    }
    .width(this.compact ? undefined : '100%')
    .height(this.compact ? 36 : undefined)
    .constraintSize({ minHeight: this.compact ? 36 : 44 })
    .padding({ left: Space.lg, right: Space.lg })
    .borderRadius(Radius.control)
    .backgroundColor(this.ground())
    .enabled(!this.disabled && !this.busy)
    .opacity(this.disabled ? 0.45 : 1)
    .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT, scale: 0.97 } : null)
    .onClick(() => {
      tap();
      this.onTap();
    })
  }
}

// A 32 vp button for a row's own answer (deny, allow, accept), primary in the accent.
@Component
export struct SmallButton {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop label: string = '';
  @Prop primary: boolean = false;
  @Prop disabled: boolean = false;
  @Prop busy: boolean = false;
  onTap: () => void = () => {};

  build() {
    Button({ type: ButtonType.Normal }) {
      if (this.busy) {
        LoadingProgress()
          .width(18)
          .height(18)
          .color(this.primary ? this.colors.primaryText : this.colors.text)
      } else {
        Text(this.label)
          .fontSize(Type.rowSub.size)
          .fontWeight(600)
          .fontColor(this.primary ? this.colors.primaryText : this.colors.text)
          .maxLines(1)
      }
    }
    .height(32)
    .constraintSize({ minWidth: 56 })
    .padding({ left: Space.md, right: Space.md })
    .borderRadius(Radius.tile)
    .backgroundColor(this.primary ? this.colors.primary : this.colors.raised)
    .enabled(!this.disabled)
    .opacity(this.disabled && !this.busy ? 0.45 : 1)
    .onClick(() => this.onTap())
  }
}

// A small rounded control naming what something is set to, tapped to change it: an optional quiet
// key before its value; active fills it in the accent.
@Component
export struct Chip {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop active: boolean = false;
  @Prop chevron: boolean = false;
  // At most this wide (vp), its words cut short; 0 for as wide as they are.
  @Prop maxWidth: number = 0;
  icon: Resource | null = null;
  // An agent whose mark leads in place of an icon, '' for none.
  @Prop mark: string = '';
  // Words after the value that stay when it is cut short, as a 「+2」.
  @Prop trailing: string = '';
  // What a screen reader says in place of the label and value, where those are cut short.
  @Prop spoken: string = '';
  // A clear button at its end, named so: '' for none.
  @Prop clearLabel: string = '';
  onTap: () => void = () => {};
  onClear: () => void = () => {};

  build() {
    Row({ space: 6 }) {
      if (this.icon !== null) {
        SymbolGlyph(this.icon)
          .fontSize(14)
          .fontColor([this.active ? this.colors.primaryText : this.colors.textMuted])
          .flexShrink(0)
      } else if (this.mark.length > 0 && hasAgentMark(this.mark)) {
        Image(agentMark(this.mark))
          .width(14)
          .height(14)
          .objectFit(ImageFit.Contain)
          .fillColor(markTint(this.mark, this.active ? this.colors.primaryText : this.colors.textMuted))
          .draggable(false)
          .flexShrink(0)
      }
      Text() {
        if (this.label.length > 0) {
          Span(`${this.label} `)
            .fontColor(this.active ? this.colors.primaryText : this.colors.text3)
        }
        Span(this.value)
          .fontColor(this.active ? this.colors.primaryText : this.colors.text)
      }
      .fontSize(13)
      .fontWeight(500)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      // Cut anywhere: cut at a word, a long model's name left half the chip empty.
      .wordBreak(WordBreak.BREAK_ALL)
      .flexShrink(1)
      if (this.trailing.length > 0) {
        Text(this.trailing)
          .fontSize(12)
          .fontWeight(500)
          .fontColor(this.active ? this.colors.primaryText : this.colors.text)
          .flexShrink(0)
      }
      if (this.chevron) {
        SymbolGlyph($r('sys.symbol.chevron_down'))
          .fontSize(14)
          .fontColor([this.active ? this.colors.primaryText : this.colors.textMuted])
      }
      if (this.clearLabel.length > 0) {
        SymbolGlyph($r('sys.symbol.xmark'))
          .fontSize(14)
          .fontColor([this.active ? this.colors.primaryText : this.colors.textMuted])
          .flexShrink(0)
          // A larger target than the mark, reaching into the chip's padding.
          .responseRegion({ x: -8, y: -9, width: 30, height: 32 })
          .accessibilityText(this.clearLabel)
          .onClick(() => {
            tap();
            this.onClear();
          })
      }
    }
    .height(32)
    .constraintSize({ maxWidth: this.maxWidth > 0 ? this.maxWidth : undefined })
    .padding({ left: 11, right: 11 })
    .borderRadius(Radius.pill)
    .backgroundColor(this.active ? this.colors.primary : this.colors.raised)
    // Its clear button stays a control of its own for a screen reader.
    .accessibilityGroup(this.clearLabel.length === 0)
    .accessibilityText(this.spoken.length > 0 ? this.spoken : this.label.length > 0 ? `${this.label} ${this.value}` : this.value)
    .onClick(() => {
      tap();
      this.onTap();
    })
  }
}

// Two or three choices side by side, the picked one raised on the card's colour.
@Component
export struct Segmented {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop values: string[] = [];
  @Prop labels: string[] = [];
  @Prop picked: string = '';
  // Across the whole width, the choices sharing it.
  @Prop wide: boolean = false;
  onPick: (value: string) => void = () => {};

  build() {
    Row() {
      ForEach(this.values, (value: string, index: number) => {
        Text(index < this.labels.length ? this.labels[index] : value)
          .layoutWeight(this.wide ? 1 : 0)
          .fontSize(13)
          .fontWeight(value === this.picked ? 600 : 400)
          .fontColor(value === this.picked ? this.colors.text : this.colors.textMuted)
          .maxLines(1)
          .textAlign(TextAlign.Center)
          .height('100%')
          .constraintSize({ minWidth: 56 })
          .padding({ left: 14, right: 14 })
          .borderRadius(Radius.sm)
          .backgroundColor(value === this.picked ? this.colors.surface : Color.Transparent)
          .border({ width: value === this.picked ? 0.5 : 0, color: this.colors.border })
          .accessibilityDescription(value === this.picked ? say('current') : '')
          .onClick(() => {
            if (value === this.picked) return;
            tap();
            this.onPick(value);
          })
      }, (value: string, index: number) => `${value}:${index}:${value === this.picked}`)
    }
    .height(34)
    .width(this.wide ? '100%' : undefined)
    .padding(2)
    .borderRadius(Radius.tile)
    .backgroundColor(this.colors.raised)
  }
}

// The session's notice as a capsule near the bottom, in the inverse colours so it never reads as
// a button; gone after a few seconds or on a tap.
@Component
export struct NoticeToast {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop @Watch('restart') text: string = '';
  onDismiss: () => void = () => {};
  private timer: number = -1;

  restart(): void {
    clearTimeout(this.timer);
    if (this.text.length === 0) return;
    this.timer = setTimeout(() => this.onDismiss(), 4000);
  }

  aboutToAppear(): void {
    this.restart();
  }

  aboutToDisappear(): void {
    clearTimeout(this.timer);
  }

  build() {
    if (this.text.length > 0) {
      Text(this.text)
        .fontSize(Type.rowSub.size)
        .lineHeight(Type.rowSub.line)
        .fontColor(this.colors.inverseText)
        .textAlign(TextAlign.Center)
        .width('100%')
        .padding({ left: Space.lg, right: Space.lg, top: 10, bottom: 10 })
        .borderRadius(Radius.pill)
        .backgroundColor(this.colors.inverse)
        .accessibilityLevel('yes')
        .onClick(() => this.onDismiss())
    }
  }
}

// A capsule saying what was just done, with the one action that takes it back (撤销), as the
// Android app's ActionToast; gone after five seconds. Recreate it (keyed) for each new deed.
@Component
export struct ActionToast {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop text: string = '';
  @Prop action: string = '';
  onAction: () => void = () => {};
  onDone: () => void = () => {};
  private timer: number = -1;

  aboutToAppear(): void {
    this.timer = setTimeout(() => this.onDone(), 5000);
  }

  aboutToDisappear(): void {
    clearTimeout(this.timer);
  }

  build() {
    Row({ space: Space.md }) {
      Text(this.text)
        .fontSize(Type.rowSub.size)
        .lineHeight(Type.rowSub.line)
        .fontColor(this.colors.inverseText)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
        .accessibilityLevel('yes')
      Text(this.action)
        .fontSize(Type.rowSub.size)
        .lineHeight(Type.rowSub.line)
        .fontWeight(600)
        .fontColor(this.colors.inverseText)
        .padding({ left: Space.md })
        .border({ width: { left: 0.5 }, color: { left: this.colors.inverseText } })
        .responseRegion({ x: 0, y: -10, width: '100%', height: 38 })
        .onClick(() => {
          tap();
          this.onAction();
        })
    }
    .width('100%')
    .padding({ left: Space.lg, right: Space.lg, top: 10, bottom: 10 })
    .borderRadius(Radius.pill)
    .backgroundColor(this.colors.inverse)
  }
}

// A small centred block for a page with nothing to list: a symbol on a soft disc, a title, a line.
@Component
export struct EmptyState {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  icon: Resource = $r('sys.symbol.ellipsis_message');
  @Prop title: string = '';
  @Prop body: string = '';

  build() {
    Column({ space: Space.md }) {
      Column() {
        SymbolGlyph(this.icon)
          .fontSize(28)
          .fontColor([this.colors.text])
      }
      .width(64)
      .height(64)
      .borderRadius(32)
      .backgroundColor(this.colors.raised)
      .justifyContent(FlexAlign.Center)
      .margin({ bottom: Space.xs })
      Text(this.title)
        .fontSize(Type.navTitle.size)
        .lineHeight(Type.navTitle.line)
        .fontWeight(Type.navTitle.weight)
        .fontColor(this.colors.text)
        .textAlign(TextAlign.Center)
      if (this.body.length > 0) {
        Text(this.body)
          .fontSize(Type.rowSub.size)
          .lineHeight(Type.rowSub.line)
          .fontColor(this.colors.textMuted)
          .textAlign(TextAlign.Center)
      }
    }
    .width('100%')
    .padding({ top: 48, bottom: 48, left: Space.xxl, right: Space.xxl })
  }
}
