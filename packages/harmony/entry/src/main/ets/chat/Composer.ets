import { common } from '@kit.AbilityKit';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { Chip, TypeSize } from '../common/Ui';
import { MOTION_KEY, dockIn } from '../common/Motion';
import { ChatImageView } from '../common/ChatImageView';
import { ComposerPickList } from '../common/ComposerPickList';
import { sessionFor } from '../common/SessionPage';
import { ChatImage, ChatModel, StageState, latestState } from '../model/chat';
import { modeName } from '../model/chat-text';
import { composerAction, composerShape, optionsEntry } from '../model/composer-state';
import { Conversation } from '../model/conversation';
import { SavedCommand, Suggestion, Trigger, agentPicks, commandPicks, expandSaved, filePicks, placeSuggestion, rankPicks, savedCommands, squadPicks,
  triggerAt } from '../model/mentions';
import { PaletteColors } from '../model/palettes';
import { effortName } from '../model/usage';
import { serviceTierName } from '../model/service-tier';
import { say } from '../model/words';
import { CallTargets, Session } from '../session/session';
import { LOCKED_KEY } from '../platform/AppLock';
import { confirmTap, tap } from '../platform/Haptics';
import { PickedPhoto, pickPhotos } from '../platform/PhotoPicker';
import { pickFiles, readPickedFile } from '../platform/DocumentPicker';
import { MAX_CHAT_FILES, MAX_FILE_BYTES, UploadedFile, fileRoom } from '../model/uploaded-files';
import { PickedFile } from '../model/new-attachments';
import { FileCard, attachmentChoices } from '../common/FileCard';
import { ChoiceList, sheetOptions } from '../common/Sheet';
import { OptionsSheet, chatOptionsLocks, chatShownOptions } from './OptionsSheet';

interface OptionChip {
  key: string;
  label: string;
  value: string;
}

// A long model name ends short of the row, so the chip after it still shows.
const CHIP_SHARE = 0.42;

// The chat's input, as the Android app's composer: idle and empty, a capsule with ＋, the options
// button and the placeholder; focused or holding a draft, a box with the attachments, the text, and a
// row of ＋, chips for the model, mode and effort the next message will use (each opening the
// options), 立刻插入 where the agent takes one, and send (or stop while a turn runs and nothing is
// written). The field is one node in both shapes, so it keeps focus as the capsule becomes the box.
// @ and / at the caret offer what the agent reads (model/mentions.ts). ＋ offers pictures, and files
// where the computer takes them; each goes up as soon as it is picked.
@Component
export struct Composer {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) motion: boolean = true;
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @Prop version: number = 0;
  @Link draft: string;
  // Pictures already uploaded for the message being written.
  @Link draftImages: ChatImage[];
  // Files already kept in the conversation's folder for it.
  @Link draftFiles: UploadedFile[];
  // The agent is at a turn, not only on background work: the input queues and offers a stop.
  @Prop turnRunning: boolean = false;
  // A message can go into the turn running now (the stage's steerable).
  @Prop canInsert: boolean = false;
  // The options sheet is the user's here (a stage to set, or a hand-off to offer).
  @Prop optionsOffered: boolean = false;
  conversationId: string = '';
  controller: TextAreaController = new TextAreaController();
  onSent: () => void = () => {};
  onHandOff: () => void = () => {};
  @State focused: boolean = false;
  @State uploading: number = 0;
  @State optionsOpen: boolean = false;
  // The choice of pictures or files, and the picker to open once it has closed ('' for none).
  @State addOpen: boolean = false;
  private picking: string = '';
  // Changes of the options still on their way to the computer.
  @State saving: number = 0;
  @State rowWidth: number = 0;
  // Where the caret is, for the @ and / menu; what it offers now, and for which @word or /word.
  @State caret: number = 0;
  @State suggestions: Suggestion[] = [];
  @State suggestionsFor: string = '';
  // Looked up once a conversation: what it may call, and the user's own commands.
  private targets: CallTargets | null = null;
  private saved: SavedCommand[] | null = null;
  private lookFor: number = 0;
  private lookTimer: number = -1;
  private session: Session | null = null;

  aboutToDisappear(): void {
    ++this.lookFor;
    if (this.lookTimer >= 0) clearTimeout(this.lookTimer);
  }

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

  private shape(): string {
    return composerShape({ text: this.draft, images: this.draftImages.length, files: this.draftFiles.length, uploading: this.uploading > 0 }, this.focused);
  }

  private canSend(): boolean {
    return (this.draft.trim().length > 0 || this.draftImages.length > 0 || this.draftFiles.length > 0) && this.uploading === 0;
  }

  private stops(): boolean {
    return composerAction({ text: this.draft, images: this.draftImages.length, files: this.draftFiles.length, uploading: this.uploading > 0 }, this.turnRunning) === 'stop';
  }

  // What the next message will use: before an agent is live, what was chosen for its start.
  private chips(): OptionChip[] {
    const stage = this.stage();
    const shown = chatShownOptions(stage, this.conversation());
    if (stage === null || shown === null) return [];
    const out: OptionChip[] = [];
    if (shown.model !== null) {
      const model = stage.models.find((each: ChatModel) => each.id === shown.model);
      out.push({ key: 'model', label: say('chip_model'), value: model !== undefined ? model.label : shown.model });
    }
    if (shown.permissionMode !== null) {
      const conversation = this.conversation();
      out.push({ key: 'mode', label: say('chip_mode'), value: modeName(conversation !== null ? conversation.agent : '', shown.permissionMode) });
    }
    if (shown.effort !== null) out.push({ key: 'effort', label: say('chip_effort'), value: effortName(shown.effort) });
    // Only a faster or slower tier than Standard earns a chip, as the row is short.
    if (shown.serviceTier !== null && shown.serviceTier !== 'default') {
      const model = stage.models.find((each: ChatModel) => each.id === shown.model);
      out.push({ key: 'serviceTier', label: say('chip_speed'), value: serviceTierName(model !== undefined ? model.serviceTiers : null, shown.serviceTier) });
    }
    return out;
  }

  private entry(): string {
    return optionsEntry(this.shape(), this.chips().length, this.optionsOffered);
  }

  private updating(): boolean {
    const conversation = this.conversation();
    return this.saving > 0 || (conversation !== null && chatOptionsLocks(this.live(), conversation, 0).note === 'options_updating');
  }

  private openOptions(): void {
    this.optionsOpen = true;
  }

  private send(steer: boolean = false): void {
    if (!this.canSend() || (steer && !this.canInsert)) return;
    confirmTap();
    // The user's own command goes as its prompt; the agent's own goes as typed.
    const expanded = this.saved !== null ? expandSaved(this.draft, this.saved) : null;
    this.live().submit(this.conversationId, expanded ?? this.draft, this.draftImages, steer && this.canInsert, this.draftFiles);
    this.suggestions = [];
    this.suggestionsFor = '';
    this.draft = '';
    this.draftImages = [];
    this.draftFiles = [];
    this.onSent();
  }

  private trigger(): Trigger | null {
    if (!this.live().mentionsSupported()) return null;
    return triggerAt(this.draft, Math.min(this.caret, this.draft.length));
  }

  private lookUp(): void {
    const trigger = this.trigger();
    const key = trigger === null ? '' : `${trigger.kind}:${trigger.start}:${this.draft.slice(trigger.start, trigger.end)}`;
    if (key === this.suggestionsFor) return;
    this.suggestionsFor = key;
    if (this.lookTimer >= 0) clearTimeout(this.lookTimer);
    const asked = ++this.lookFor;
    this.suggestions = [];
    if (trigger === null || trigger.query.length > 200) return;
    // Long enough that a word typed at speed asks once.
    this.lookTimer = setTimeout(() => {
      this.lookTimer = -1;
      this.findPicks(trigger).then((found: Suggestion[]) => {
        if (asked === this.lookFor) this.suggestions = found.slice(0, 30);
      });
    }, trigger.kind === 'mention' ? 120 : 0);
  }

  private async findPicks(trigger: Trigger): Promise<Suggestion[]> {
    const conversation = this.conversation();
    if (conversation === null) return [];
    const session = this.live();
    if (trigger.kind === 'command') {
      if (this.saved === null) this.saved = savedCommands(await session.savedCommands(), conversation.projectPaths);
      const stage = this.stage();
      return commandPicks(trigger, stage !== null ? stage.commands : [], this.saved);
    }
    if (this.targets === null) this.targets = await session.callTargets(this.conversationId);
    const called = rankPicks(agentPicks(this.targets.agents).concat(squadPicks(this.targets.squads)), trigger.query);
    const files = filePicks(await session.searchFiles(this.conversationId, trigger.query), conversation.agent, conversation.projectPaths.length > 0 ? conversation.projectPaths[0] : '');
    return called.concat(files);
  }

  private choose(pick: Suggestion): void {
    const trigger = this.trigger();
    if (trigger === null) return;
    tap();
    const placed = placeSuggestion(this.draft, trigger, pick);
    ++this.lookFor;
    this.draft = placed.text;
    this.caret = placed.caret;
    this.suggestions = [];
    this.suggestionsFor = `picked:${placed.caret}`;
    setTimeout(() => this.controller.caretPosition(placed.caret), 0);
  }

  // Up to ten pictures a message, as core takes; each goes up as soon as it is picked.
  private async addPhotos(): Promise<void> {
    tap();
    const room = 10 - this.draftImages.length;
    if (room <= 0) return;
    const photos = await pickPhotos(room);
    for (const photo of photos) {
      this.uploading += 1;
      this.upload(photo);
    }
  }

  private async upload(photo: PickedPhoto): Promise<void> {
    const uploaded = await this.live().uploadImage(photo.bytes, photo.width, photo.height);
    this.uploading -= 1;
    if (uploaded !== null) this.draftImages = this.draftImages.concat([uploaded]);
  }

  private removeImage(id: string): void {
    this.draftImages = this.draftImages.filter((each: ChatImage) => each.id !== id);
  }

  // A choice of pictures or files where the computer takes files; otherwise straight to the pictures.
  private add(): void {
    if (this.live().filesSupported()) {
      tap();
      this.addOpen = true;
    } else {
      this.addPhotos();
    }
  }

  // The system's picker opens once the sheet has gone: it cannot show over a sheet still closing.
  private chosen(): void {
    const kind = this.picking;
    this.picking = '';
    if (kind === 'photos') this.addPhotos();
    else if (kind === 'files') this.addFiles();
  }

  // Up to ten files a message, each checked against core's limit, read and put in the
  // conversation's folder at once.
  private async addFiles(): Promise<void> {
    const session = this.live();
    if (fileRoom(this.draftFiles.length, 1).room === 0) {
      session.tell(say('draft_files_full', MAX_CHAT_FILES));
      return;
    }
    const picked = await pickFiles(this.getUIContext().getHostContext() as common.UIAbilityContext, MAX_CHAT_FILES - this.draftFiles.length);
    const room = fileRoom(this.draftFiles.length + this.uploading, picked.length);
    if (room.over) session.tell(say('draft_files_full', MAX_CHAT_FILES));
    for (const file of picked.slice(0, room.room)) {
      if (file.size > MAX_FILE_BYTES) {
        session.tell(say('file_too_large', '10 MB'));
        continue;
      }
      this.uploading += 1;
      await this.uploadFile(file);
    }
  }

  private async uploadFile(file: PickedFile): Promise<void> {
    let bytes: Uint8Array | null = null;
    try {
      bytes = readPickedFile(file.uri, MAX_FILE_BYTES);
    } catch (error) {
      this.live().tell(say('file_pick_failed'));
    }
    const uploaded = bytes === null ? null : await this.live().uploadFile(bytes, file.name, this.conversationId);
    this.uploading -= 1;
    if (uploaded === null || this.draftFiles.length >= MAX_CHAT_FILES || this.draftFiles.some((each: UploadedFile) => each.path === uploaded.path)) return;
    this.draftFiles = this.draftFiles.concat([uploaded]);
  }

  private removeFile(path: string): void {
    this.draftFiles = this.draftFiles.filter((each: UploadedFile) => each.path !== path);
  }

  private placeholder(): Resource {
    if (this.canInsert) return $r('app.string.insert_placeholder');
    return this.turnRunning ? $r('app.string.queue_placeholder') : $r('app.string.message_placeholder');
  }

  @Builder
  Round(icon: Resource, label: Resource, action: () => void) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(icon)
        .fontSize(20)
        .fontColor([this.colors.textMuted])
    }
    .width(36)
    .height(36)
    .backgroundColor(Color.Transparent)
    .accessibilityText(label)
    .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT } : null)
    .onClick(action)
  }

  @Builder
  Plus() {
    this.Round($r('sys.symbol.plus'), this.live().filesSupported() ? $r('app.string.add_attachment') : $r('app.string.add_image'), () => {
      this.add();
    })
  }

  @Builder
  OptionsButton() {
    this.Round($r('sys.symbol.slider_horizontal_2_square'), $r('app.string.options'), () => {
      tap();
      this.openOptions();
    })
  }

  @Builder
  SendButton() {
    if (this.stops()) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.square_fill'))
          .fontSize(12)
          .fontColor([this.colors.text])
      }
      .width(36)
      .height(36)
      .backgroundColor(this.colors.raised)
      .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT } : null)
      .accessibilityText($r('app.string.stop'))
      .onClick(() => {
        confirmTap();
        this.live().interrupt(this.conversationId);
      })
    } else {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.arrow_up'))
          .fontSize(18)
          .fontColor([this.canSend() ? this.colors.accentText : this.colors.text3])
          .symbolEffect(new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP), this.motion && this.canSend() ? 1 : -1)
      }
      .width(36)
      .height(36)
      .accessibilityText($r('app.string.send'))
      .clickEffect(this.motion ? { level: ClickEffectLevel.LIGHT } : null)
      .enabled(this.canSend())
      .backgroundColor(this.canSend() ? this.colors.accent : this.colors.sunken)
      .onClick(() => this.send())
    }
  }

  @Builder
  Files() {
    Column({ space: Space.sm }) {
      ForEach(this.draftFiles, (file: UploadedFile) => {
        FileCard({ name: file.name, bytes: file.size, cardWidth: 210, removable: true, onRemove: () => this.removeFile(file.path) })
      }, (file: UploadedFile) => file.path)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ top: 5, right: 5 })
  }

  @Builder
  AddChoices() {
    Column() {
      ChoiceList({ choices: attachmentChoices(), current: [], onPick: (kind: string) => {
        this.picking = kind;
        this.addOpen = false;
      } })
    }
    .width('100%')
    .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl })
    .backgroundColor(this.colors.bg)
  }

  @Builder
  Pictures() {
    Flex({ wrap: FlexWrap.Wrap }) {
      ForEach(this.draftImages, (picture: ChatImage) => {
        Stack({ alignContent: Alignment.TopEnd }) {
          ChatImageView({ picture: picture, longSide: 56, session: this.live() })
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark'))
              .fontSize(10)
              .fontColor([this.colors.bg])
          }
          .width(20)
          .height(20)
          .backgroundColor(this.colors.text)
          .accessibilityText($r('app.string.remove_image'))
          .onClick(() => this.removeImage(picture.id))
        }
        .margin({ right: Space.sm, bottom: Space.xs })
      }, (picture: ChatImage) => picture.id)
      if (this.uploading > 0) {
        Column() {
          LoadingProgress()
            .width(24)
            .height(24)
            .color(this.colors.textMuted)
        }
        .width(56)
        .height(56)
        .justifyContent(FlexAlign.Center)
        .borderRadius(Radius.md)
        .backgroundColor(this.colors.raised)
        .accessibilityText($r('app.string.uploading'))
      }
    }
    .width('100%')
  }

  @Builder
  Actions() {
    Row({ space: Space.sm }) {
      this.Plus()
      Scroll() {
        Row({ space: 6 }) {
          if (this.entry() === 'chips') {
            ForEach(this.chips(), (chip: OptionChip) => {
              Chip({ label: chip.label, value: chip.value, maxWidth: Math.round(this.rowWidth * CHIP_SHARE), onTap: () => this.openOptions() })
            }, (chip: OptionChip) => `${chip.key}:${chip.value}:${this.rowWidth}`)
          } else if (this.entry() === 'chip') {
            Chip({ icon: $r('sys.symbol.slider_horizontal_2_square'), value: say('options'), onTap: () => this.openOptions() })
          }
        }
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .layoutWeight(1)
      if (this.canInsert && this.canSend()) {
        Text($r('app.string.insert_now'))
          .fontSize(Type.rowSub.size)
          .fontWeight(600)
          .fontColor(this.colors.accent)
          .constraintSize({ minHeight: 36 })
          .padding({ left: Space.xs, right: Space.xs })
          .accessibilityDescription($r('app.string.insert_now_hint'))
          .transition(dockIn())
          .onClick(() => this.send(true))
      }
      this.SendButton()
    }
    .width('100%')
    .margin({ left: -6 })
  }

  @Builder
  OptionsTitle() {
    Row({ space: Space.sm }) {
      Text($r('app.string.options'))
        .fontSize(Type.navTitle.size + 2)
        .fontWeight(Type.navTitle.weight)
        .fontColor(this.colors.text)
      if (this.updating()) {
        Text($r('app.string.options_updating'))
          .fontSize(Type.meta.size)
          .fontColor(this.colors.textMuted)
      }
    }
    .height('100%')
  }

  @Builder
  Options() {
    OptionsSheet({
      version: this.version, saving: this.saving, conversationId: this.conversationId,
      onSaving: (change: number) => {
        this.saving += change;
      },
      onHandOff: () => {
        this.optionsOpen = false;
        this.onHandOff();
      },
      onClose: () => {
        this.optionsOpen = false;
      }
    })
  }

  build() {
    Column({ space: Space.sm }) {
      if (this.suggestions.length > 0 && this.trigger() !== null) {
        ComposerPickList({ suggestions: this.suggestions, onChoose: (pick: Suggestion) => this.choose(pick) })
      }
      Column({ space: this.shape() === 'pill' ? 0 : Space.sm }) {
        if (this.shape() === 'box' && (this.draftImages.length > 0 || this.uploading > 0)) {
          this.Pictures()
        }
        if (this.shape() === 'box' && this.draftFiles.length > 0) {
          this.Files()
        }
        Row({ space: Space.sm }) {
          if (this.shape() === 'pill') {
            this.Plus()
            if (this.entry() === 'button') {
              this.OptionsButton()
            }
          }
          TextArea({ text: this.draft, placeholder: this.placeholder(), controller: this.controller })
            .fontSize(TypeSize.body)
            .fontColor(this.colors.text)
            .placeholderColor(this.colors.text3)
            .backgroundColor(Color.Transparent)
            .padding({ left: this.shape() === 'pill' ? 0 : Space.xs, right: Space.xs, top: this.shape() === 'pill' ? Space.sm : 0, bottom: this.shape() === 'pill' ? Space.sm : 0 })
            .constraintSize({ minHeight: 28, maxHeight: this.shape() === 'pill' ? 120 : 150 })
            .layoutWeight(1)
            .onFocus(() => {
              this.focused = true;
            })
            .onBlur(() => {
              this.focused = false;
            })
            .onChange((value: string) => {
              // Typing at the end keeps the caret there, whether or not the keyboard reports it.
              const atEnd = this.caret >= this.draft.length;
              this.draft = value;
              if (atEnd) this.caret = value.length;
              this.lookUp();
            })
            .onTextSelectionChange((start: number, end: number) => {
              this.caret = start === end ? end : -1;
              this.lookUp();
            })
          if (this.shape() === 'pill') {
            this.SendButton()
          }
        }
        .width('100%')
        if (this.shape() === 'box') {
          this.Actions()
        }
      }
      .width('100%')
      .constraintSize({ minHeight: this.shape() === 'pill' ? 48 : 0 })
      .justifyContent(FlexAlign.Center)
      .padding(this.shape() === 'pill' ? { left: 6, right: 6 } : { left: Space.md, right: Space.md, top: 10, bottom: Space.sm })
      .borderRadius(Radius.floating)
      // A solid colour, from the first frame to the last: a blur of what scrolls behind it, or a shadow, costs
      // a frame each while the page slides in, and a switch from one to the other afterwards shows as a flash.
      .backgroundColor(this.colors.surface)
      .border({ width: 0.5, color: this.shape() === 'pill' ? this.colors.border : this.colors.borderStrong })
      .onAreaChange((_: Area, area: Area) => {
        const width = Number(area.width);
        if (Math.abs(width - this.rowWidth) > 1) this.rowWidth = width;
      })
      .bindSheet(this.addOpen && !this.locked, this.AddChoices(), sheetOptions($r('app.string.add_attachment'), this.colors, false, () => {
        this.addOpen = false;
        this.chosen();
      }))
    }
    .width('100%')
    .bindSheet(this.optionsOpen && !this.locked, this.Options(), {
      height: SheetSize.MEDIUM,
      detents: [SheetSize.MEDIUM, SheetSize.LARGE],
      dragBar: true,
      showClose: true,
      title: this.OptionsTitle(),
      backgroundColor: this.colors.bg,
      maskColor: this.colors.overlay,
      onDisappear: () => {
        this.optionsOpen = false;
      }
    })
  }
}
