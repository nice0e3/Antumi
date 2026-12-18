import { Session } from '../session/session';
import { ModeNote, StartModeChoice, StartModel, defaultModel, modeNote, resolveStartMode, startModes } from '../model/start';
import { ModelProvider, agentTakesProviders, effortDetail, effortName } from '../model/usage';
import { providerChoiceShown, servingProviders } from '../model/conversation-options';
import { agentName } from '../model/conversation';
import { modeDescription, modeName } from '../model/chat-text';
import { say } from '../model/words';
import { ServiceTierChoice, keptStartTier, serviceTierChoices, serviceTierName } from '../model/service-tier';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { agentMark, markTint, hasAgentMark } from './Ui';
import { ChoiceList, SheetChoice, sheetOptions } from './Sheet';
import { ListGroup, ListRow } from './ListGroup';
import { LOCKED_KEY } from '../platform/AppLock';

// What an agent starts with, held by the page that starts it: the provider, model, effort and
// mode picked, each falling back as the Android app's useStartOptions does.
@Observed
export class StartPick {
  agent: string | null = null;
  provider: string | null = null;
  models: StartModel[] | null = null;
  loading: boolean = false;
  model: string | null = null;
  effort: string | null = null;
  // The agent's speed tier picked here, null for its own default (a new conversation only).
  serviceTier: string | null = null;
  // The mode the user picked here, null for none.
  mode: string | null = null;
  // A handed-off chat's mode, which the new agent takes over in where it offers it.
  from: string | null = null;
  // The computer's default mode for a new conversation; null for none, and for a task.
  defaultMode: string | null = null;
  nativeModes: boolean = false;
  nativeDshPresets: boolean = false;

  shownModel(): StartModel | null {
    const models = this.models ?? [];
    return models.find((each: StartModel) => each.id === this.model) ?? defaultModel(models);
  }

  modes(): string[] {
    return this.agent === null ? [] : startModes(this.agent, this.shownModel(), this.nativeDshPresets)
      .filter((mode: string) => this.nativeModes || (mode !== 'dontAsk' && mode !== 'fullAccess'));
  }

  modeChoice(): StartModeChoice {
    if (this.agent === null) return { mode: 'ask', fallbackFrom: null };
    return resolveStartMode(this.agent, this.modes(), this.mode, this.from, this.defaultMode, this.loading);
  }

  shownMode(): string {
    return this.modeChoice().mode;
  }

  note(): ModeNote {
    return this.agent === null ? { text: '', tone: 'muted' } : modeNote(this.agent, this.modeChoice());
  }

  efforts(): string[] {
    const model = this.shownModel();
    return model === null ? [] : model.efforts;
  }

  // Sent only when picked: left out, the computer starts the agent's own.
  pickedModel(): string | null {
    const model = this.shownModel();
    return this.model !== null && model !== null && model.id === this.model ? this.model : null;
  }

  pickedEffort(): string | null {
    return this.effort !== null && this.efforts().indexOf(this.effort) >= 0 ? this.effort : null;
  }

  // Standard first, then the model's tiers; null where none is offered (see serviceTierChoices).
  serviceTierChoices(supported: boolean): ServiceTierChoice[] | null {
    const model = this.shownModel();
    return this.agent === null ? null : serviceTierChoices(supported, this.agent, this.provider !== null, model === null ? null : model.serviceTiers);
  }

  pickedServiceTier(): string | null {
    const model = this.shownModel();
    return keptStartTier(model === null ? null : model.serviceTiers, this.serviceTier);
  }

  // A tier the new model does not offer goes with the old one, as on the computer.
  pickModel(id: string): void {
    const model = (this.models ?? []).find((each: StartModel) => each.id === id);
    this.model = id;
    this.serviceTier = keptStartTier(model === undefined ? null : model.serviceTiers, this.serviceTier);
  }
}

// Loads the agent's models for the provider picked; a stale answer for another pick is dropped.
export async function loadModels(session: Session, pick: StartPick): Promise<void> {
  const agent = pick.agent;
  const provider = pick.provider;
  if (agent === null) return;
  pick.loading = true;
  const models = await session.agentModels(agent, provider);
  if (pick.agent !== agent || pick.provider !== provider) return;
  pick.models = models ?? [];
  pick.loading = false;
}

// Whether there is a provider to pick (the Android app's ProviderChoice): the computer takes one, the
// agent runs on one, and one serves it or one is picked already.
export function providerShown(session: Session | null, pick: StartPick): boolean {
  const agent = pick.agent;
  if (session === null || agent === null || !session.providersSupported() || !agentTakesProviders(agent)) return false;
  return providerChoiceShown(pick.provider, servingProviders(session.providers, agent));
}

export function providerName(session: Session | null, pick: StartPick): string {
  if (pick.provider === null) return say('own_configuration');
  const agent = pick.agent;
  const serving = session === null || agent === null ? [] : servingProviders(session.providers, agent);
  const found = serving.find((provider: ModelProvider) => provider.id === pick.provider);
  return found !== undefined ? found.name : say('provider_unavailable');
}

// A new provider has its own models: the picks made on the last one go.
export function pickProvider(session: Session | null, pick: StartPick, provider: string | null): void {
  pick.provider = provider;
  pick.model = null;
  pick.effort = null;
  pick.serviceTier = null;
  pick.models = null;
  if (session !== null) loadModels(session, pick);
}

export function modelLabel(pick: StartPick): string {
  const model = pick.shownModel();
  return model !== null ? model.label : '…';
}

export function effortLabel(pick: StartPick): string {
  const effort = pick.pickedEffort();
  return effort !== null ? effortName(effort) : say('agent_default');
}

export function serviceTierLabel(pick: StartPick): string {
  const tier = pick.pickedServiceTier();
  const model = pick.shownModel();
  return tier !== null ? serviceTierName(model === null ? null : model.serviceTiers, tier) : say('follow_default');
}

// The title of a start option's sheet: provider, mode, model or effort.
export function startOptionTitle(kind: string): string {
  if (kind === 'provider') return say('provider');
  if (kind === 'mode') return say('permission_mode');
  if (kind === 'model') return say('model');
  if (kind === 'service_tier') return say('service_tier');
  return say('effort');
}

// The choices for one of the start options, in a sheet: provider, mode, model or effort. modes:
// those offered, where fewer than the agent's (a task that runs straight away offers no planning).
@Component
export struct StartOptionSheet {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @ObjectLink pick: StartPick;
  session: Session | null = null;
  @Prop picking: string = '';
  @Prop modes: string[] = [];
  onClose: () => void = () => {};

  private choices(): SheetChoice[] {
    const agent = this.pick.agent ?? '';
    const out: SheetChoice[] = [];
    if (this.picking === 'provider') {
      out.push({ value: '', label: say('own_configuration'), detail: '' });
      const serving = this.session === null ? [] : servingProviders(this.session.providers, agent);
      for (const provider of serving) out.push({ value: provider.id, label: provider.name, detail: '' });
    } else if (this.picking === 'mode') {
      for (const mode of this.modes.length > 0 ? this.modes : this.pick.modes()) {
        out.push({ value: mode, label: modeName(agent, mode), detail: modeDescription(agent, mode) ?? '' });
      }
    } else if (this.picking === 'model') {
      for (const model of this.pick.models ?? []) out.push({ value: model.id, label: model.label, detail: model.description ?? '' });
    } else if (this.picking === 'service_tier') {
      out.push({ value: '', label: say('follow_default'), detail: '' });
      for (const tier of this.pick.serviceTierChoices(this.session !== null && this.session.serviceTiersSupported()) ?? []) {
        out.push({ value: tier.value, label: tier.label, detail: tier.detail });
      }
    } else {
      for (const effort of this.pick.efforts()) out.push({ value: effort, label: effortName(effort), detail: effortDetail(effort) ?? '' });
    }
    return out;
  }

  private current(): string[] {
    if (this.picking === 'provider') return [this.pick.provider ?? ''];
    if (this.picking === 'mode') return [this.pick.shownMode()];
    if (this.picking === 'model') {
      const model = this.pick.shownModel();
      return model !== null ? [model.id] : [];
    }
    if (this.picking === 'service_tier') return [this.pick.pickedServiceTier() ?? ''];
    const effort = this.pick.pickedEffort();
    return effort !== null ? [effort] : [];
  }

  private choose(value: string): void {
    if (this.picking === 'provider') pickProvider(this.session, this.pick, value.length > 0 ? value : null);
    else if (this.picking === 'mode') this.pick.mode = value;
    else if (this.picking === 'model') this.pick.pickModel(value);
    else if (this.picking === 'service_tier') this.pick.serviceTier = value.length > 0 ? value : null;
    else this.pick.effort = value;
    this.onClose();
  }

  build() {
    Scroll() {
      Column({ space: Space.md }) {
        ChoiceList({ choices: this.choices(), current: this.current(), detailLines: this.picking === 'mode' ? 3 : 1, onPick: (value: string) => this.choose(value) })
        if (this.picking === 'provider') {
          Text($r('app.string.configure_providers_on_computer'))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
            .width('100%')
        }
      }
      .width('100%')
      .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl })
    }
    .width('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .backgroundColor(this.colors.bg)
  }
}

// The agents to choose from, one row of chips; the picked one stands out.
@Component
export struct AgentChips {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop agents: string[] = [];
  @Prop picked: string = '';
  onPick: (agent: string) => void = () => {};

  build() {
    Scroll() {
      Row({ space: Space.sm }) {
        ForEach(this.agents, (agent: string) => {
          Row({ space: Space.sm }) {
            if (hasAgentMark(agent)) {
              Image(agentMark(agent))
                .width(16)
                .height(16)
                .objectFit(ImageFit.Contain)
                .fillColor(markTint(agent, agent === this.picked ? this.colors.accent : this.colors.text))
                .draggable(false)
            }
            Text(agentName(agent))
              .fontSize(Type.rowSub.size + 1)
              .fontWeight(600)
              .fontColor(agent === this.picked ? this.colors.accent : this.colors.text)
          }
          .padding({ left: 14, right: 14, top: 9, bottom: 9 })
          .borderRadius(Radius.pill)
          .backgroundColor(agent === this.picked ? this.colors.accentSoft : this.colors.surface)
          .border({ width: 1, color: agent === this.picked ? this.colors.accent : this.colors.border })
          .accessibilityGroup(true)
          .accessibilityText(agentName(agent))
          .accessibilityDescription(agent === this.picked ? say('current') : '')
          .onClick(() => this.onPick(agent))
        }, (agent: string) => `${agent}:${agent === this.picked}`)
      }
      .padding({ left: Space.inset, right: Space.inset })
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .align(Alignment.Start)
    .width('100%')
    // Out to the page's edges, so a chip cut off at the right reads as scrollable.
    .margin({ left: -Space.inset, right: -Space.inset })
  }
}

// The provider, then the mode, model and effort an agent starts in as rows, each opening its
// choices in a sheet (the Android app's StartOptionsGroup, on the hand-off page).
@Component
export struct StartOptionsGroup {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @ObjectLink pick: StartPick;
  session: Session | null = null;
  @State picking: string = '';

  @Builder
  Choices() {
    StartOptionSheet({ pick: this.pick, session: this.session, picking: this.picking, onClose: () => {
      this.picking = '';
    } })
  }

  @Builder
  ProviderRow() {
    ListRow({ title: say('provider'), value: providerName(this.session, this.pick), chevron: true, first: true, onTap: () => {
      this.picking = 'provider';
    } })
  }

  @Builder
  OptionRows() {
    ListRow({
      icon: $r('sys.symbol.checkmark_shield'), title: say('permission_mode'), subtitle: this.pick.note().text, subtitleTone: this.pick.note().tone,
      subtitleLines: 3, value: modeName(this.pick.agent ?? '', this.pick.shownMode()), tone: this.pick.note().tone === 'danger' ? 'danger' : '', first: true,
      onTap: () => {
        this.picking = 'mode';
      }
    })
    if (this.pick.loading || (this.pick.models ?? []).length > 0) {
      ListRow({
        icon: $r('sys.symbol.memory_module'), title: say('model'), value: modelLabel(this.pick),
        onTap: (this.pick.models ?? []).length > 0 ? () => {
          this.picking = 'model';
        } : null
      })
    }
    if (this.pick.efforts().length > 0) {
      ListRow({ icon: $r('sys.symbol.lightbulb'), title: say('effort'), value: effortLabel(this.pick), onTap: () => {
        this.picking = 'effort';
      } })
    }
  }

  build() {
    Column({ space: Space.lg }) {
      if (providerShown(this.session, this.pick)) {
        ListGroup() {
          this.ProviderRow()
        }
      }
      if (this.pick.agent !== null) {
        ListGroup({ title: say('options') }) {
          this.OptionRows()
        }
      }
    }
    .width('100%')
    .bindSheet(this.picking.length > 0 && !this.locked, this.Choices(), sheetOptions(startOptionTitle(this.picking), this.colors, this.picking === 'model', () => {
      this.picking = '';
    }))
  }
}
