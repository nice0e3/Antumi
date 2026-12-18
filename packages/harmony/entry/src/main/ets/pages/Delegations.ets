import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { AgentCall, delegationOrder, delegationStarting, delegationSummary, delegationWaitText } from '../model/handed-out';
import { delegationStateName } from '../model/agent-work';
import { AgentProfile } from '../model/agents';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { ActionButton, EmptyState } from '../common/Ui';
import { MarkdownView } from '../common/MarkdownView';
import { SheetBody, sheetOptions } from '../common/Sheet';
import { RingedAvatar, faceColorOf, faceIdOf, mascotOf } from '../common/AgentFace';
import { LinkBanner } from '../common/TabPage';
import { LOCKED_KEY } from '../platform/AppLock';
import { MOTION_KEY } from '../common/Motion';
import { tap } from '../platform/Haptics';

@Builder
export function DelegationsBuilder(name: string, param: Object) {
  DelegationsPage({ conversationId: typeof param === 'string' ? param : '' })
}

// What a conversation delegated, as the Android app's DelegationsScreen: each member with its name,
// what it was asked or brought back and its state, latest first. A member opens its conversation
// (read from the computer first, as the phone may not hold it); one not started yet, and any
// member's 详情, open a panel with the whole task and result. Live through the members' change
// notifications, subscribed before the list is read (session.followHandedOut).
@Component
struct DelegationsPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @StorageProp(MOTION_KEY) motion: boolean = true;
  conversationId: string = '';
  @State version: number = 0;
  // The member whose details are open; '' for none.
  @State detailsOf: string = '';
  @State opening: string = '';
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private pathStack: NavPathStack | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
    this.version = session.version;
    session.followHandedOut(this.conversationId);
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
    this.live().unfollowHandedOut(this.conversationId);
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  private online(): boolean {
    return this.live().status === 'online';
  }

  private calls(): AgentCall[] {
    return delegationOrder(this.live().agentCallsOf(this.conversationId));
  }

  private details(): AgentCall | null {
    return this.calls().find((each: AgentCall) => each.id === this.detailsOf) ?? null;
  }

  // Its saved agent's face where the phone knows it; a direct call runs as a stand-in, with its mark.
  private saved(call: AgentCall): AgentProfile | null {
    const agents = this.live().agents;
    return agents === null ? null : agents.find((each: AgentProfile) => each.id === call.profile.id) ?? null;
  }

  private tone(call: AgentCall): string {
    if (call.state === 'awaiting') return this.colors.waiting;
    if (call.state === 'failed') return this.colors.danger;
    if (call.state === 'running' || call.state === 'starting') return this.colors.running;
    if (call.state === 'completed') return this.colors.success;
    return this.colors.textMuted;
  }

  private ring(call: AgentCall): string {
    if (call.state === 'awaiting') return 'waiting';
    return call.state === 'running' || call.state === 'starting' ? 'running' : '';
  }

  private async open(call: AgentCall): Promise<void> {
    if (this.opening.length > 0) return;
    this.opening = call.id;
    const id = await this.live().conversationToOpen(call.conversationId, true);
    this.opening = '';
    if (id !== null && this.pathStack !== null) {
      this.detailsOf = '';
      this.pathStack.pushPathByName('chat', id);
    }
  }

  private reconnect(): void {
    const session = this.live();
    if (session.status === 'online') session.readHandedOutAgain(this.conversationId);
    else if (session.current !== null) session.connect(session.current);
  }

  @Builder
  State(call: AgentCall) {
    Row({ space: Space.xs }) {
      if ((call.state === 'running' || call.state === 'starting') && this.motion) {
        LoadingProgress()
          .width(14)
          .height(14)
          .color(this.tone(call))
      }
      Text(delegationStateName(call.state))
        .fontSize(Type.meta.size)
        .fontColor(this.tone(call))
    }
  }

  @Builder
  Member(call: AgentCall, first: boolean) {
    Column({ space: Space.sm }) {
      Row({ space: Space.sm }) {
        RingedAvatar({
          agent: call.profile.agent, faceId: faceIdOf(this.saved(call)), mascot: mascotOf(this.saved(call)), color: faceColorOf(this.saved(call)), side: 32,
          status: this.ring(call)
        })
        Column({ space: Space.xs }) {
          Row({ space: Space.sm }) {
            Text(call.profile.name)
              .fontSize(Type.rowSub.size + 1)
              .fontWeight(600)
              .fontColor(this.colors.text)
              .maxLines(2)
              .layoutWeight(1)
            this.State(call)
          }
          .width('100%')
          Text(delegationSummary(call))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(call.error !== null ? this.colors.danger : this.colors.textMuted)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
        .layoutWeight(1)
        if (this.opening === call.id) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(this.colors.textMuted)
        } else {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(14)
            .fontColor([this.colors.text3])
        }
      }
      .width('100%')
      .accessibilityGroup(true)
      .accessibilityText(say('delegation_progress_for', call.profile.name))
      .enabled(this.opening.length === 0 && (this.online() || delegationStarting(call)))
      .onClick(() => {
        tap();
        if (delegationStarting(call)) this.detailsOf = call.id;
        else this.open(call);
      })
      Row() {
        if (delegationStarting(call)) {
          Text(delegationWaitText(call))
            .fontSize(Type.meta.size)
            .fontColor(this.colors.textMuted)
        } else {
          Text($r('app.string.delegation_details'))
            .fontSize(Type.meta.size)
            .fontWeight(600)
            .fontColor(this.colors.accent)
            .padding({ top: Space.xs, bottom: Space.xs })
            .onClick(() => {
              tap();
              this.detailsOf = call.id;
            })
        }
      }
      .width('100%')
      .padding({ left: 32 + Space.sm })
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: Space.md, bottom: Space.sm })
    .border({ width: { top: first ? 0 : 0.5 }, color: { top: this.colors.border } })
  }

  @Builder
  Details() {
    SheetBody() {
      if (this.details() !== null) {
        // At the start, with the text under it; alone in the sheet's column it sat centred.
        Row() {
          this.State(this.details()!)
        }
        .width('100%')
        Column({ space: Space.sm }) {
          Text($r('app.string.delegation_task'))
            .fontSize(Type.meta.size)
            .fontColor(this.colors.textMuted)
          Text(this.details()!.instruction)
            .fontSize(Type.rowSub.size + 1)
            .lineHeight(Type.rowTitle.line)
            .fontColor(this.colors.text)
            .copyOption(CopyOptions.LocalDevice)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        if (this.details()!.error !== null) {
          Text(this.details()!.error)
            .fontSize(Type.rowSub.size + 1)
            .fontColor(this.colors.danger)
            .copyOption(CopyOptions.LocalDevice)
            .width('100%')
        }
        if (this.details()!.result !== null) {
          Column({ space: Space.sm }) {
            Text($r('app.string.delegation_result'))
              .fontSize(Type.meta.size)
              .fontColor(this.colors.textMuted)
            MarkdownView({ text: this.details()!.result ?? '' })
          }
          .alignItems(HorizontalAlign.Start)
          .width('100%')
        }
        if (delegationStarting(this.details()!)) {
          Text(delegationWaitText(this.details()!))
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .width('100%')
        } else {
          ActionButton({
            label: say('open_conversation'), disabled: !this.online(), busy: this.opening === this.detailsOf,
            onTap: () => {
              const call = this.details();
              if (call !== null) this.open(call);
            }
          })
        }
      }
    }
  }

  @Builder
  Muted(text: string) {
    Text(text)
      .fontSize(Type.rowSub.size)
      .lineHeight(Type.rowSub.line)
      .fontColor(this.colors.textMuted)
      .width('100%')
  }

  build() {
    NavDestination() {
      Scroll() {
        Column({ space: Space.md }) {
          LinkBanner({
            status: this.live().status,
            onRetry: () => this.reconnect(),
            onPair: () => {
              if (this.pathStack !== null) this.pathStack.pushPathByName('pair', '');
            }
          })
          if (this.live().agentCallsError(this.conversationId) !== null) {
            Text(this.live().agentCallsError(this.conversationId))
              .fontSize(Type.rowSub.size)
              .fontColor(this.colors.danger)
              .width('100%')
            if (this.online() && this.live().delegationsSupported()) {
              ActionButton({ label: say('retry'), compact: true, onTap: () => this.reconnect() })
            }
          } else if (this.online() && !this.live().agentCallsRead(this.conversationId)) {
            this.Muted(say('delegations_loading'))
          } else if (this.live().agentCallsRead(this.conversationId) && this.calls().length === 0) {
            EmptyState({ icon: $r('sys.symbol.person_2'), title: say('delegations_none') })
          }
          if (this.calls().length > 0) {
            Column() {
              ForEach(this.calls(), (call: AgentCall, index: number) => {
                this.Member(call, index === 0)
              }, (call: AgentCall, index: number) => `${index === 0}:${call.id}:${call.state}:${call.updatedAt}:${this.opening === call.id}:${this.online()}`)
            }
            .width('100%')
            .borderRadius(Radius.group)
            .backgroundColor(this.colors.surface)
            .clip(true)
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
      .bindSheet(this.details() !== null && !this.locked, this.Details(), sheetOptions(this.details() !== null ? this.details()!.profile.name : '', this.colors, true, () => {
        this.detailsOf = '';
      }))
    }
    .title(say('delegations'))
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
