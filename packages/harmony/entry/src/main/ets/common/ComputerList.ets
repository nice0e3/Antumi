import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Computer } from '../session/computers';
import { ago } from '../model/conversation';
import { say } from '../model/words';
import { sessionFor, statusText } from './SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { ListGroup, ROW_PADDING, RowDivider } from './ListGroup';
import { tap } from '../platform/Haptics';

// The paired computers as rows, as the Android app's computers.tsx: each with its link, the current
// one checked, then pairing another. The 我的 tab lists them; the header's computer button opens
// them in a sheet.

const TILE = 36;
const TEXT_INSET = ROW_PADDING + TILE + Space.md;

// The link's colour: the current computer's live status, a grey for the others.
export function linkColor(colors: PaletteColors, status: string): string {
  if (status === 'online') return colors.success;
  if (status === 'connecting') return colors.running;
  if (status === 'revoked') return colors.danger;
  return colors.text3;
}

// Switches to a computer where it is; one that revoked this phone is paired again (false).
export function openComputer(session: Session, computer: Computer): boolean {
  if (session.current === computer.key && session.status === 'revoked') return false;
  if (session.current !== computer.key || session.status !== 'online') session.connect(computer.key);
  return true;
}

@Component
export struct ComputerList {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @State version: number = 0;
  @State now: number = Date.now();
  @Prop title: string = '';
  // Pairing in a card of its own, as the sheet has it, rather than under the computers.
  @Prop separatePair: boolean = false;
  onPick: (computer: Computer) => void = () => {};
  onPair: () => void = () => {};
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.now = Date.now();
    });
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

  private current(computer: Computer): boolean {
    return this.live().current === computer.key;
  }

  private status(computer: Computer): string {
    return this.current(computer) ? this.live().status : 'idle';
  }

  private linkText(computer: Computer): ResourceStr {
    if (this.current(computer)) return statusText(this.live().status);
    if (computer.lastOnlineAt === null) return $r('app.string.never_online');
    return say('offline_since', ago(computer.lastOnlineAt, this.now));
  }

  @Builder
  ComputerRow(computer: Computer, first: boolean) {
    Column() {
      RowDivider(first, TEXT_INSET, this.colors.border)
      Row({ space: Space.md }) {
        Column() {
          SymbolGlyph($r('sys.symbol.computer'))
            .fontSize(20)
            .fontColor([this.colors.text])
        }
        .width(TILE)
        .height(TILE)
        .borderRadius(Radius.tile)
        .backgroundColor(this.colors.raised)
        .justifyContent(FlexAlign.Center)
        Column({ space: 2 }) {
          Row({ space: 6 }) {
            Text(computer.name)
              .fontSize(Type.rowTitle.size)
              .lineHeight(Type.rowTitle.line)
              .fontColor(this.colors.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
            Text(computer.access === 'operate' ? $r('app.string.access_operate') : $r('app.string.access_view'))
              .fontSize(Type.meta.size)
              .fontColor(this.colors.text3)
          }
          .width('100%')
          Row({ space: 6 }) {
            Circle()
              .width(7)
              .height(7)
              .fill(linkColor(this.colors, this.status(computer)))
            Text(this.linkText(computer))
              .fontSize(Type.rowSub.size)
              .lineHeight(Type.rowSub.line)
              .fontColor(this.status(computer) === 'revoked' ? this.colors.danger : this.colors.textMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1)
          }
          .width('100%')
        }
        .layoutWeight(1)
        Column() {
          if (this.current(computer)) {
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(20)
              .fontColor([this.colors.selected])
          }
        }
        .width(20)
      }
      .width('100%')
      .constraintSize({ minHeight: 56 })
      .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: 10 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .accessibilityGroup(true)
    .accessibilityDescription(this.current(computer) ? say('current') : '')
    .onClick(() => {
      tap();
      this.onPick(computer);
    })
  }

  @Builder
  PairRow(first: boolean) {
    Column() {
      RowDivider(first, TEXT_INSET, this.colors.border)
      Row({ space: Space.md }) {
        Column() {
          SymbolGlyph($r('sys.symbol.qrcode'))
            .fontSize(20)
            .fontColor([this.colors.text])
        }
        .width(TILE)
        .height(TILE)
        .borderRadius(Radius.tile)
        .backgroundColor(this.colors.raised)
        .justifyContent(FlexAlign.Center)
        Text($r('app.string.pair_new_computer'))
          .fontSize(Type.rowTitle.size)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(16)
          .fontColor([this.colors.text3])
      }
      .width('100%')
      .constraintSize({ minHeight: 56 })
      .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: 10 })
    }
    .width('100%')
    .stateStyles({ pressed: { .backgroundColor(this.colors.press) }, normal: { .backgroundColor(Color.Transparent) } })
    .onClick(() => {
      tap();
      this.onPair();
    })
  }

  // The rows read the session as they draw (a builder's arguments are taken once).
  @Builder
  Rows() {
    ForEach(this.live().computers, (computer: Computer, index: number) => {
      this.ComputerRow(computer, index === 0)
    }, (computer: Computer, index: number) => `${index}:${computer.key}:${computer.name}:${computer.access}:${this.current(computer)}:${this.live().status}:${this.now}`)
    if (!this.separatePair) {
      this.PairRow(this.live().computers.length === 0)
    }
  }

  build() {
    Column({ space: Space.md }) {
      if (this.live().computers.length > 0 || !this.separatePair) {
        ListGroup({ title: this.title }) {
          this.Rows()
        }
      }
      if (this.separatePair) {
        ListGroup() {
          this.PairRow(true)
        }
      }
    }
    .width('100%')
  }
}
