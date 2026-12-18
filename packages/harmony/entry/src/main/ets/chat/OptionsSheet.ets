import { common } from '@kit.AbilityKit';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { ActionButton } from '../common/Ui';
import { sessionFor } from '../common/SessionPage';
import { ChatModel, ShownOptions, StageState, latestState, shownOptions } from '../model/chat';
import { modeName } from '../model/chat-text';
import { Conversation, agentName, handOffable } from '../model/conversation';
import { OptionLocks, OptionPick, memberModeSwitchable, offeredPermissionModes, optionLocks, optionsNoteText, providerChoiceShown, servingProviders,
  shownOption } from '../model/conversation-options';
import { PaletteColors } from '../model/palettes';
import { ModelProvider, agentTakesProviders, effortDetail, effortName } from '../model/usage';
import { say } from '../model/words';
import { ServiceTierChoice, serviceTierChoices } from '../model/service-tier';
import { Session } from '../session/session';
import { tap } from '../platform/Haptics';

interface Choice {
  value: string;
  label: string;
  detail: string | null;
}

interface ProviderOption {
  id: string | null;
  name: string;
}

// What the conversation's options sheet reads, for it and for the composer that opens it.
export function chatOptionsLocks(session: Session, conversation: Conversation, saving: number): OptionLocks {
  const memberMode = memberModeSwitchable(conversation, session.memberModeSwitchSupported());
  return optionLocks(conversation, conversation.turn !== null, saving > 0, memberMode);
}

// The mode, model and effort the options show: the running agent's, or with none running, what the
// next start takes. null without a stage to offer them.
export function chatShownOptions(stage: StageState | null, conversation: Conversation | null): ShownOptions | null {
  if (stage === null || conversation === null) return null;
  return shownOptions(stage, {
    running: conversation.sessionId !== null, permissionMode: conversation.permissionMode, model: conversation.nextModel, effort: conversation.nextEffort,
    serviceTier: conversation.nextServiceTier
  });
}

// The conversation's options, opened from the composer (the Android app's options sheet): the
// agent to hand off to, the provider, then each of mode, model and effort as a list. A pick shows
// at once and gives way to what the computer then reports; what the computer would refuse is
// greyed, with one line saying why. A save in progress is said beside the sheet's title, by the
// composer, so the lists under the user's finger do not move (saving, onSaving).
@Component
export struct OptionsSheet {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop version: number = 0;
  @Prop saving: number = 0;
  conversationId: string = '';
  onSaving: (change: number) => void = () => {};
  onHandOff: () => void = () => {};
  onClose: () => void = () => {};
  @State picks: Map<string, OptionPick> = new Map<string, OptionPick>();
  // '' for the lists, provider while picking one.
  @State picking: string = '';

  private session: Session | null = null;

  // Read through the change counter, so whatever shows the session redraws when it changes.
  private live(): Session {
    if (this.version < 0 || this.session === null) this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    return this.session;
  }

  private conversation(): Conversation | null {
    return this.live().conversations.get(this.conversationId) ?? null;
  }

  private stage(): StageState | null {
    return latestState(this.live().chatItems(this.conversationId));
  }

  private agent(): string {
    const conversation = this.conversation();
    return conversation === null ? '' : conversation.agent;
  }

  private reported(option: string): string | null {
    const shown = chatShownOptions(this.stage(), this.conversation());
    if (shown === null) return null;
    if (option === 'permissionMode') return shown.permissionMode;
    // Standard is what a model listing tiers runs at unless told otherwise.
    if (option === 'serviceTier') return shown.serviceTier ?? 'default';
    return option === 'model' ? shown.model : shown.effort;
  }

  private current(option: string): string | null {
    return shownOption(this.picks.get(option) ?? null, this.reported(option));
  }

  private locks(): OptionLocks {
    const conversation = this.conversation();
    if (conversation === null) return { permissionMode: true, model: true, note: '' };
    return chatOptionsLocks(this.live(), conversation, this.saving);
  }

  // The standing reason, above the lists; a save in progress is the composer's to say.
  private note(): string {
    const conversation = this.conversation();
    if (conversation === null) return '';
    const standing = chatOptionsLocks(this.live(), conversation, 0).note;
    return standing === 'options_updating' ? '' : optionsNoteText(standing);
  }

  private modes(): Choice[] {
    const conversation = this.conversation();
    const stage = this.stage();
    if (conversation === null || stage === null) return [];
    const memberMode = memberModeSwitchable(conversation, this.live().memberModeSwitchSupported());
    return offeredPermissionModes(conversation, stage.permissionModes, memberMode).map((mode: string): Choice => ({ value: mode, label: modeName(conversation.agent, mode), detail: null }));
  }

  private models(): Choice[] {
    const stage = this.stage();
    return stage === null ? [] : stage.models.map((model: ChatModel): Choice => ({ value: model.id, label: model.label, detail: model.description }));
  }

  private efforts(): Choice[] {
    const stage = this.stage();
    const model = stage === null ? undefined : stage.models.find((each: ChatModel) => each.id === this.current('model'));
    return model === undefined ? [] : model.efforts.map((effort: string): Choice => ({ value: effort, label: effortName(effort), detail: effortDetail(effort) }));
  }

  // Codex's speed tiers on its own account, where the current model lists any.
  private serviceTiers(): Choice[] {
    const conversation = this.conversation();
    const stage = this.stage();
    if (conversation === null || stage === null || conversation.providerChangePending) return [];
    const model = stage.models.find((each: ChatModel) => each.id === this.current('model'));
    const choices = serviceTierChoices(this.live().serviceTiersSupported(), conversation.agent, conversation.modelProvider !== null,
      model === undefined ? null : model.serviceTiers);
    return choices === null ? [] : choices.map((choice: ServiceTierChoice): Choice => ({ value: choice.value, label: choice.label, detail: choice.detail.length > 0 ? choice.detail : null }));
  }

  private pick(option: string, value: string): void {
    if (value === this.current(option)) return;
    const next = new Map<string, OptionPick>(this.picks);
    next.set(option, { value: value, reported: this.reported(option) });
    this.picks = next;
    this.onSaving(1);
    this.live().setOption(this.conversationId, option, value).then((saved: boolean) => {
      this.onSaving(-1);
      // Refused: back to what the computer still reports. A newer pick for it stays.
      const held = this.picks.get(option);
      if (saved || held === undefined || held.value !== value) return;
      const rest = new Map<string, OptionPick>(this.picks);
      rest.delete(option);
      this.picks = rest;
    });
  }

  private handOffOffered(): boolean {
    const conversation = this.conversation();
    return conversation !== null && this.live().canHandOff() && handOffable(conversation);
  }

  private serving(): ModelProvider[] {
    return servingProviders(this.live().providers, this.agent());
  }

  private providerShown(): boolean {
    const conversation = this.conversation();
    return conversation !== null && this.live().providersSupported() && agentTakesProviders(this.agent()) && providerChoiceShown(conversation.modelProvider, this.serving());
  }

  // A provider is picked while the agent is between turns, and never for one Antumi manages.
  private providerLocked(): boolean {
    const conversation = this.conversation();
    if (conversation === null) return true;
    return this.saving > 0 || conversation.managed || conversation.workspaceReadOnly || conversation.starting || (conversation.sessionId !== null && conversation.turn !== 'idle');
  }

  // Locked only by the turn under way: said, as it lifts when the turn ends.
  private turnHoldsProvider(): boolean {
    const conversation = this.conversation();
    return conversation !== null && !conversation.managed && !conversation.workspaceReadOnly && !conversation.starting && this.saving === 0
      && conversation.sessionId !== null && conversation.turn !== 'idle';
  }

  private providerName(): string {
    const conversation = this.conversation();
    const id = conversation === null ? null : conversation.modelProvider;
    if (id === null) return say('own_configuration');
    const found = this.serving().find((provider: ModelProvider) => provider.id === id);
    return found !== undefined ? found.name : say('provider_unavailable');
  }

  // The agent's own configuration first, then each provider that serves it.
  private providerOptions(): ProviderOption[] {
    const out: ProviderOption[] = [{ id: null, name: say('own_configuration') }];
    for (const provider of this.serving()) out.push({ id: provider.id, name: provider.name });
    return out;
  }

  private pickProvider(provider: string | null): void {
    this.picking = '';
    this.onClose();
    this.getUIContext().showAlertDialog({
      title: $r('app.string.provider'),
      message: $r('app.string.provider_switch_confirm'),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.switch_provider'),
        action: () => {
          this.live().switchProvider(this.conversationId, provider);
        }
      }
    });
  }

  @Builder
  GroupTitle(title: string) {
    Text(title)
      .fontSize(Type.sectionLabel.size)
      .lineHeight(Type.sectionLabel.line)
      .fontWeight(Type.sectionLabel.weight)
      .fontColor(this.colors.text3)
      .padding({ left: Space.md, right: Space.md })
  }

  @Builder
  OptionRow(label: string, detail: string | null, checked: boolean, first: boolean, disabled: boolean, chevron: boolean, action: () => void) {
    Row({ space: Space.md }) {
      Column({ space: 2 }) {
        Text(label)
          .fontSize(Type.rowTitle.size + 1)
          .lineHeight(Type.rowTitle.line + 2)
          .fontWeight(checked ? 600 : 400)
          .fontColor(this.colors.text)
        if (detail !== null && detail.length > 0) {
          Text(detail)
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)
      if (checked) {
        SymbolGlyph($r('sys.symbol.checkmark'))
          .fontSize(18)
          .fontColor([this.colors.selected])
      } else if (chevron) {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([this.colors.text3])
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 48 })
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .border({ width: { top: first ? 0 : 0.5 }, color: { top: this.colors.border } })
    .opacity(disabled ? 0.4 : 1)
    .accessibilityGroup(true)
    .accessibilityDescription(checked ? say('current') : '')
    .onClick(() => {
      if (disabled) return;
      tap();
      action();
    })
  }

  @Builder
  ChoiceList(title: string, option: string, choices: Choice[], disabled: boolean) {
    if (choices.length > 0) {
      Column({ space: 6 }) {
        this.GroupTitle(title)
        Column() {
          ForEach(choices, (choice: Choice, index: number) => {
            this.OptionRow(choice.label, choice.detail, choice.value === this.current(option), index === 0, disabled, false, () => this.pick(option, choice.value))
          }, (choice: Choice, index: number) => `${option}:${choice.value}:${choice.value === this.current(option)}:${disabled}:${index}`)
        }
        .width('100%')
        .borderRadius(Radius.group)
        .backgroundColor(this.colors.surface)
        .clip(true)
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
    }
  }

  build() {
    Scroll() {
      Column({ space: Space.md }) {
        if (this.picking === 'provider') {
          Column() {
            ForEach(this.providerOptions(), (option: ProviderOption, index: number) => {
              this.OptionRow(option.name, null, option.id === (this.conversation() !== null ? this.conversation()!.modelProvider : null), index === 0, false, false,
                () => this.pickProvider(option.id))
            }, (option: ProviderOption) => `${option.id ?? ''}`)
          }
          .width('100%')
          .borderRadius(Radius.group)
          .backgroundColor(this.colors.surface)
          .clip(true)
          Text($r('app.string.configure_providers_on_computer'))
            .fontSize(Type.rowSub.size)
            .fontColor(this.colors.textMuted)
            .width('100%')
          ActionButton({ label: say('back'), onTap: () => {
            this.picking = '';
          } })
        } else {
          if (this.handOffOffered()) {
            Column({ space: 6 }) {
              this.GroupTitle(say('agent'))
              Column() {
                this.OptionRow(agentName(this.agent()), say('hand_off_action'), false, true, false, true, () => this.onHandOff())
              }
              .width('100%')
              .borderRadius(Radius.group)
              .backgroundColor(this.colors.surface)
              .clip(true)
            }
            .alignItems(HorizontalAlign.Start)
            .width('100%')
          }
          if (this.note().length > 0) {
            Text(this.note())
              .fontSize(Type.rowSub.size)
              .lineHeight(Type.rowSub.line)
              .fontColor(this.colors.textMuted)
              .width('100%')
          }
          if (this.providerShown()) {
            Column() {
              this.OptionRow(say('provider'), this.providerName(), false, true, this.providerLocked(), !this.providerLocked(), () => {
                this.picking = 'provider';
              })
            }
            .width('100%')
            .borderRadius(Radius.group)
            .backgroundColor(this.colors.surface)
            .clip(true)
            if (this.turnHoldsProvider()) {
              Text($r('app.string.options_busy'))
                .fontSize(Type.rowSub.size)
                .lineHeight(Type.rowSub.line)
                .fontColor(this.colors.textMuted)
                .width('100%')
            }
          }
          if (this.stage() !== null) {
            this.ChoiceList(say('permission_mode'), 'permissionMode', this.modes(), this.locks().permissionMode)
            this.ChoiceList(say('model'), 'model', this.models(), this.locks().model)
            this.ChoiceList(say('effort'), 'effort', this.efforts(), this.locks().model)
            this.ChoiceList(say('service_tier'), 'serviceTier', this.serviceTiers(), this.locks().model)
          }
        }
      }
      .width('100%')
      .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl })
    }
    .width('100%')
    // The sheet's height, not the content's: sized to its content it never scrolled, and the models
    // and efforts below the fold could not be reached.
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .backgroundColor(this.colors.bg)
  }
}
