import { common } from '@kit.AbilityKit';
import { pasteboard, BusinessError } from '@kit.BasicServicesKit';
import { decodePairingCode } from '../link/pairing';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { scanCode, scannerAvailable } from '../platform/HmsKits';
import { confirmTap, tap } from '../platform/Haptics';

@Builder
export function PairBuilder(name: string, param: Object) {
  PairPage()
}

// Pairing with a computer: its pairing link pasted in (the desktop's 复制配对链接), then the code
// both screens show while the user allows it on the computer.
@Component
struct PairPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @State link: string = '';
  @State code: string = '';
  @State error: string = '';
  @State busy: boolean = false;
  @State canScan: boolean = false;
  private session: Session | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.checkScanner();
  }

  // Leaving the page gives the pairing up, as on Android, so the computer's prompt is not left open.
  aboutToDisappear(): void {
    if (this.session !== null) this.session.cancelPairing();
  }

  private async checkScanner(): Promise<void> {
    this.canScan = await scannerAvailable();
  }

  // The QR code the computer shows, read by the system's scanner; it pairs at once.
  private async scan(): Promise<void> {
    tap();
    const read = await scanCode(this.getUIContext().getHostContext() as common.UIAbilityContext);
    if (read === null) return;
    this.link = read.trim();
    if (decodePairingCode(this.link) === null) {
      this.error = say('not_a_pairing_code');
      return;
    }
    this.start();
  }

  private async start(): Promise<void> {
    const session = this.session;
    if (session === null || this.busy) return;
    if (decodePairingCode(this.link) === null) {
      this.error = say('not_a_pairing_code');
      return;
    }
    confirmTap();
    this.busy = true;
    this.error = '';
    const failed = await session.pair(this.link, (code: string) => {
      this.code = code;
    });
    this.busy = false;
    if (failed !== null) {
      this.code = '';
      this.error = failed;
      return;
    }
    // Back to the list, which the session already updated.
    if (this.pathStack !== null) this.pathStack.pop();
  }

  private pasteFrom(): void {
    try {
      const data: pasteboard.PasteData = pasteboard.getSystemPasteboard().getDataSync();
      const text = data.getPrimaryText();
      if (typeof text === 'string') this.link = text.trim();
    } catch (error) {
      this.error = say('clipboard_unreadable', (error as BusinessError).message);
    }
  }

  @Builder
  Digits() {
    Row({ space: 6 }) {
      ForEach(this.code.split(''), (digit: string, index: number) => {
        Text(digit)
          .fontSize(26)
          .fontWeight(FontWeight.Bold)
          .fontFamily('monospace')
          .fontColor(this.colors.text)
          .textAlign(TextAlign.Center)
          .width(42)
          .height(54)
          .borderRadius(Radius.md)
          .backgroundColor(this.colors.raised)
          .margin({ left: index === 3 ? Space.md : 0 })
      }, (digit: string, index: number) => `${index}:${digit}`)
    }
    // Read out as one code, not six boxes.
    .accessibilityGroup(true)
    .accessibilityText(say('confirmation_code', this.code.split('').join(' ')))
  }

  build() {
    NavDestination() {
      Column({ space: Space.lg }) {
        if (this.code.length > 0) {
          Column({ space: Space.lg }) {
            Text($r('app.string.confirm_on_computer'))
              .fontSize(17)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.text)
            this.Digits()
            Text($r('app.string.confirm_on_computer_hint'))
              .fontSize(14)
              .fontColor(this.colors.textMuted)
              .textAlign(TextAlign.Center)
            LoadingProgress()
              .width(28)
              .height(28)
              .color(this.colors.textMuted)
              .accessibilityLevel('no')
          }
          .width('100%')
          .padding({ top: Space.xxl, bottom: Space.xxl, left: Space.lg, right: Space.lg })
          .backgroundColor(this.colors.surface)
          .borderRadius(Radius.lg)
          .border({ width: 0.5, color: this.colors.border })
        } else {
          if (this.canScan) {
            Column({ space: Space.md }) {
              SymbolGlyph($r('sys.symbol.qrcode'))
                .fontSize(44)
                .fontColor([this.colors.accent])
              Text($r('app.string.scan_hint'))
                .fontSize(14)
                .lineHeight(20)
                .fontColor(this.colors.textMuted)
                .textAlign(TextAlign.Center)
              Button($r('app.string.scan_to_pair'))
                .height(46)
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .borderRadius(Radius.md)
                .backgroundColor(this.colors.accent)
                .fontColor(this.colors.accentText)
                .enabled(!this.busy)
                .onClick(() => {
                  this.scan();
                })
            }
            .width('100%')
            .padding({ top: Space.xl, bottom: Space.xl, left: Space.lg, right: Space.lg })
            .borderRadius(Radius.lg)
            .backgroundColor(this.colors.surface)
            .border({ width: 0.5, color: this.colors.border })
            Text($r('app.string.or_paste'))
              .fontSize(13)
              .fontColor(this.colors.text3)
              .width('100%')
              .textAlign(TextAlign.Center)
          } else {
            Text($r('app.string.pair_hint'))
              .fontSize(14)
              .lineHeight(20)
              .fontColor(this.colors.textMuted)
          }
          TextArea({ text: this.link, placeholder: $r('app.string.pair_placeholder') })
            .fontSize(14)
            .fontFamily('monospace')
            .fontColor(this.colors.text)
            .constraintSize({ minHeight: 120 })
            .backgroundColor(this.colors.surface)
            .borderRadius(Radius.md)
            .border({ width: 1, color: this.colors.border })
            .onChange((value: string) => {
              this.link = value;
              this.error = '';
            })
          Row({ space: Space.sm }) {
            PasteButton({ icon: PasteIconStyle.LINES, text: PasteDescription.PASTE, buttonType: ButtonType.Capsule })
              .backgroundColor(this.colors.raised)
              .fontColor(this.colors.text)
              .iconColor(this.colors.text)
              .onClick((event: ClickEvent, result: PasteButtonOnClickResult) => {
                if (result === PasteButtonOnClickResult.SUCCESS) this.pasteFrom();
              })
            Blank()
            Button(this.busy ? $r('app.string.pairing') : $r('app.string.pair'))
              .enabled(!this.busy && this.link.trim().length > 0)
              .backgroundColor(this.colors.accent)
              .fontColor(this.colors.accentText)
              .onClick(() => {
                this.start();
              })
          }
          .width('100%')
        }
        if (this.error.length > 0) {
          Text(this.error)
            .fontSize(14)
            .fontColor(this.colors.danger)
            .textAlign(TextAlign.Center)
            .width('100%')
        }
      }
      .width('100%')
      .padding({ left: Space.lg, right: Space.lg, top: Space.sm })
    }
    .title($r('app.string.pair_computer'))
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
