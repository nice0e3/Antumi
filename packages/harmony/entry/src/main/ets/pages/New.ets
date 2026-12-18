import { common } from '@kit.AbilityKit';
import { LengthMetrics } from '@kit.ArkUI';
import { ComposerPickList } from '../common/ComposerPickList';
import { ChatImageView } from '../common/ChatImageView';
import { ChatImage, commandsOf } from '../model/chat';
import { SavedCommand, Suggestion, Trigger, agentPicks, commandPicks, expandSaved, filePicks, placeSuggestion, rankPicks, savedCommands, squadPicks,
  triggerAt } from '../model/mentions';
import { FileToSend, Session } from '../session/session';
import { agentName, folderName } from '../model/conversation';
import { modeName } from '../model/chat-text';
import { NewImage, PickedFile, carriedAttachments, filesOffered, imageRoom, taskImageRefs } from '../model/new-attachments';
import { MAX_CHAT_FILES, MAX_FILE_BYTES, fileRoom } from '../model/uploaded-files';
import { newTaskMode, offersStartChoice, runModesOf } from '../model/task-start';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { StartOptionSheet, StartPick, effortLabel, loadModels, modelLabel, providerName, providerShown, serviceTierLabel, startOptionTitle } from '../common/StartOptions';
import { ChoiceList, SheetChoice, sheetOptions } from '../common/Sheet';
import { LinkBanner } from '../common/TabPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { ActionButton, Chip, EmptyState, SectionLabel, Segmented } from '../common/Ui';
import { PaletteColors } from '../model/palettes';
import { LOCKED_KEY } from '../platform/AppLock';
import { KEYBOARD_KEY } from '../platform/Keyboard';
import { confirmTap, tap } from '../platform/Haptics';
import { PickedPhoto, pickPhotos } from '../platform/PhotoPicker';
import { pickFiles, readPickedFile } from '../platform/DocumentPicker';
import { FileCard, attachmentChoices } from '../common/FileCard';

@Builder
export function NewConversationBuilder(name: string, param: Object) {
  NewPage({ initial: 'conversation', agentAsked: typeof param === 'string' ? param : '' })
}

@Builder
export function NewTaskBuilder(name: string, param: Object) {
  NewPage({ initial: 'task' })
}

// One page for starting a conversation or writing down a task, switched at its top, as the Android
// app's new sheet: what to do, then where, by whom and how as chips each opening a sheet, and the
// button that starts it pinned above the keyboard. A task also has a title and whether it plans
// first. What is written and attached stays when switching sides. Only in recent projects, which is
// all core takes from a phone. A conversation also carries files where the computer takes them,
// kept on the phone until it starts (model/new-attachments.ts); a task takes pictures only.
@Component
struct NewPage {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @StorageProp(KEYBOARD_KEY) keyboard: number = 0;
  // conversation or task, the side it opens on.
  initial: string = 'conversation';
  // The agent it opens with, as a 「直接用 Agent」 tile picks it; '' for the first the computer has ready.
  agentAsked: string = '';
  @State kind: string = 'conversation';
  @State version: number = 0;
  @State title: string = '';
  // The first message, or a task's details.
  @State text: string = '';
  @State caret: number = 0;
  @State suggestions: Suggestion[] = [];
  @State projects: string[] | null = null;
  // The primary first.
  @State picked: string[] = [];
  @State agents: string[] | null = null;
  @State agentsFailed: boolean = false;
  @State @Watch('lookUp') pick: StartPick = new StartPick();
  @State worktree: boolean = false;
  // What the computer said of each project; one not answered for yet counts as git, so the choice
  // does not flicker away while it is asked.
  @State git: Map<string, boolean> = new Map<string, boolean>();
  // plan or run, for a task where the agent offers both.
  @State start: string = 'plan';
  @State images: NewImage[] = [];
  @State uploading: number = 0;
  // Files for the conversation side, read and sent once it starts.
  @State files: PickedFile[] = [];
  // The choice of pictures or files, and the picker to open once it has closed ('' for none).
  @State addOpen: boolean = false;
  private picking: string = '';
  // The sheet open: projects, agent, provider, mode, model or effort; '' for none.
  @State sheet: string = '';
  @State busy: boolean = false;
  @State rowWidth: number = 0;
  private inputController: TextAreaController = new TextAreaController();
  private queryVersion: number = 0;
  private timer: number = -1;
  private saved: SavedCommand[] = [];
  private session: Session | null = null;
  private pathStack: NavPathStack | null = null;
  private unsubscribe: (() => void) | null = null;
  // The connection the lists were read on: a new one reads them again.
  private readOn: Object | null = null;

  aboutToAppear(): void {
    this.kind = this.initial;
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      this.followSession();
    });
    this.followSession();
  }

  aboutToDisappear(): void {
    ++this.queryVersion;
    if (this.timer >= 0) clearTimeout(this.timer);
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  // Asked again on each connection, so a page opened while reconnecting fills in once online.
  private followSession(): void {
    const session = this.live();
    this.followDefaultMode();
    if (session.status !== 'online' || session.welcome === null || session.welcome === this.readOn) return;
    this.readOn = session.welcome;
    this.loadProjects();
    this.loadAgents();
  }

  // A new conversation starts in the computer's default mode; a task keeps none.
  private followDefaultMode(): void {
    const wanted = this.kind === 'conversation' ? this.live().defaultPermissionMode : null;
    if (this.pick.defaultMode !== wanted) this.pick.defaultMode = wanted;
  }

  private task(): boolean {
    return this.kind === 'task';
  }

  private switchTo(kind: string): void {
    this.kind = kind;
    this.sheet = '';
    this.suggestions = [];
    ++this.queryVersion;
    this.followDefaultMode();
  }

  private operates(): boolean {
    return this.live().status === 'online' && this.live().canOperate();
  }

  private lookUp(): void {
    const version = ++this.queryVersion;
    this.suggestions = [];
    if (this.timer >= 0) clearTimeout(this.timer);
    const session = this.session;
    const agent = this.pick.agent;
    const trigger = triggerAt(this.text, this.caret);
    if (this.task() || session === null || !session.draftCompletionsSupported() || agent === null || trigger === null || trigger.query.length > 200 ||
      this.picked.length === 0) return;
    this.timer = setTimeout(() => this.findPicks(session, agent, trigger, version), 120);
  }

  private async findPicks(session: Session, agent: string, trigger: Trigger, version: number): Promise<void> {
    const projects = this.picked;
    const result = await session.draftCompletions(agent, projects, this.pick.provider, this.pick.shownMode(), trigger.kind, trigger.query);
    if (version !== this.queryVersion || result === null) return;
    if (trigger.kind === 'command') {
      const saved = savedCommands(await session.savedCommands(), projects);
      if (version !== this.queryVersion) return;
      this.saved = saved;
      this.suggestions = commandPicks(trigger, commandsOf(result['commands']), saved).slice(0, 30);
    } else {
      const targets = agentPicks(result['agents'] ?? null).concat(squadPicks(result['squads'] ?? null));
      this.suggestions = rankPicks(targets, trigger.query).concat(filePicks(result['files'] ?? null, agent, projects[0])).slice(0, 30);
    }
  }

  private choose(pick: Suggestion): void {
    const trigger = triggerAt(this.text, this.caret);
    if (trigger === null || !this.live().draftCompletionsSupported()) return;
    const placed = placeSuggestion(this.text, trigger, pick);
    ++this.queryVersion;
    this.text = placed.text;
    this.caret = placed.caret;
    this.suggestions = [];
    setTimeout(() => this.inputController.caretPosition(placed.caret), 0);
  }

  private async loadProjects(): Promise<void> {
    const projects = await this.live().recentProjects();
    this.projects = projects;
    if (this.picked.length === 0 && projects.length > 0) this.setPicked([projects[0]]);
  }

  private async loadAgents(): Promise<void> {
    this.agentsFailed = false;
    const agents = await this.live().readyAgents();
    this.agentsFailed = agents === null;
    this.agents = agents ?? [];
    if (agents === null || agents.length === 0) return;
    const current = this.pick.agent;
    if (current !== null && agents.indexOf(current) >= 0) return;
    this.pickAgent(agents.indexOf(this.agentAsked) >= 0 ? this.agentAsked : agents[0]);
  }

  private pickAgent(agent: string): void {
    const pick = new StartPick();
    pick.agent = agent;
    pick.nativeModes = (this.live()?.welcome?.features.indexOf('codebuddy-native-permission-modes') ?? -1) >= 0;
    pick.nativeDshPresets = (this.live()?.welcome?.features.indexOf('dsh-native-permission-presets') ?? -1) >= 0;
    pick.defaultMode = this.kind === 'conversation' ? this.live().defaultPermissionMode : null;
    this.pick = pick;
    loadModels(this.live(), pick);
  }

  private setPicked(paths: string[]): void {
    this.picked = paths;
    this.saved = [];
    this.lookUp();
    for (const path of paths) {
      if (!this.git.has(path)) this.askGit(path);
    }
  }

  private async askGit(path: string): Promise<void> {
    const answer = await this.live().isGitProject(path);
    const next = new Map<string, boolean>(this.git);
    // Not knowing counts as git, and is not asked again.
    next.set(path, answer ?? true);
    this.git = next;
  }

  // The first picked is the primary; picking it away hands that to the next. The last one stays.
  private toggleProject(path: string): void {
    const at = this.picked.indexOf(path);
    if (at < 0) this.setPicked(this.picked.concat([path]));
    else if (this.picked.length > 1) this.setPicked(this.picked.filter((each: string) => each !== path));
  }

  // Core lays out a worktree of every project, so each must be a git repo.
  private worktreeOffered(): boolean {
    return this.picked.length > 0 && this.picked.every((path: string) => this.git.get(path) !== false);
  }

  private choice(): boolean {
    return this.pick.agent !== null && offersStartChoice(this.pick.modes());
  }

  // A task shows its mode only when it runs straight away; planning needs none.
  private modeShown(): boolean {
    return this.pick.agent !== null && (!this.task() || (this.choice() && this.start === 'run'));
  }

  private noteShown(): boolean {
    return this.modeShown() && this.pick.note().text.length > 0 && this.pick.note().tone !== 'muted';
  }

  private ready(): boolean {
    if (!this.operates() || this.busy || this.uploading > 0 || this.picked.length === 0 || this.pick.agent === null) return false;
    if (this.task()) return this.title.trim().length > 0;
    return this.live().defaultModeKnown && !this.pick.loading && (this.text.trim().length > 0 || this.images.length > 0 || this.filesShown());
  }

  // Files go with a conversation, where the computer takes them; a task keeps them aside unsent.
  private filesTaken(): boolean {
    return filesOffered(this.kind, this.live().filesSupported());
  }

  private filesShown(): boolean {
    return this.filesTaken() && this.files.length > 0;
  }

  private async submit(): Promise<void> {
    const session = this.live();
    const agent = this.pick.agent;
    if (agent === null || !this.ready()) return;
    confirmTap();
    this.busy = true;
    const carried = carriedAttachments(this.kind, this.live().filesSupported(), this.images, this.files);
    const images = carried.images;
    if (this.task()) {
      const created = await session.createTask({
        title: this.title.trim(), details: this.text.trim(), repos: this.picked, agent: agent,
        modelProvider: this.pick.provider, model: this.pick.pickedModel(), effort: this.pick.pickedEffort(),
        permissionMode: newTaskMode(this.start, this.pick.modes(), this.pick.shownMode()), images: taskImageRefs(images)
      });
      this.busy = false;
      if (created !== null && this.pathStack !== null) this.pathStack.replacePathByName('task', created.id);
      return;
    }
    const id = await session.startConversation({
      agent: agent, projectPaths: this.picked, worktree: this.worktree && this.worktreeOffered(), text: expandSaved(this.text, this.saved) ?? this.text.trim(),
      images: images.map((image: NewImage): ChatImage => ({ id: image.id, width: image.width, height: image.height })),
      files: carried.files.map((file: PickedFile): FileToSend => ({ name: file.name, read: (): Uint8Array => readPickedFile(file.uri, MAX_FILE_BYTES) })),
      permissionMode: this.pick.shownMode(), modelProvider: this.pick.provider, model: this.pick.pickedModel(), effort: this.pick.pickedEffort(),
      serviceTier: this.speedShown() ? this.pick.pickedServiceTier() : null
    });
    this.busy = false;
    if (id !== null && this.pathStack !== null) this.pathStack.replacePathByName('chat', id);
  }

  // Each picture goes up as soon as it is picked, as in a chat, up to a chat's limit.
  private async addPhotos(): Promise<void> {
    tap();
    const room = imageRoom(this.images, this.uploading);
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
    if (uploaded === null || imageRoom(this.images, 0) <= 0) return;
    this.images = this.images.concat([{ id: uploaded.id, width: uploaded.width, height: uploaded.height, name: photo.name.length > 0 ? photo.name : say('image_name') }]);
  }

  private removeImage(id: string): void {
    this.images = this.images.filter((each: NewImage) => each.id !== id);
  }

  private plusEnabled(): boolean {
    return imageRoom(this.images, this.uploading) > 0 || (this.filesTaken() && this.files.length < MAX_CHAT_FILES);
  }

  // A choice of pictures or files on the conversation side where the computer takes files.
  private add(): void {
    if (this.filesTaken()) {
      tap();
      this.addOpen = true;
    } else {
      this.addPhotos();
    }
  }

  private chosen(): void {
    const kind = this.picking;
    this.picking = '';
    if (kind === 'photos') this.addPhotos();
    else if (kind === 'files') this.addFiles();
  }

  // Kept on the phone, each checked against core's limit now: the conversation they go into is
  // made only on Start. A size the picker could not tell is learnt by reading the file.
  private async addFiles(): Promise<void> {
    const session = this.live();
    if (fileRoom(this.files.length, 1).room === 0) {
      session.tell(say('draft_files_full', MAX_CHAT_FILES));
      return;
    }
    const picked = await pickFiles(this.getUIContext().getHostContext() as common.UIAbilityContext, MAX_CHAT_FILES - this.files.length);
    const room = fileRoom(this.files.length, picked.length);
    if (room.over) session.tell(say('draft_files_full', MAX_CHAT_FILES));
    const kept: PickedFile[] = [];
    for (const file of picked.slice(0, room.room)) {
      let size = file.size;
      if (size < 0) {
        try {
          size = readPickedFile(file.uri, MAX_FILE_BYTES).length;
        } catch (error) {
          session.tell(say('file_too_large', '10 MB'));
          continue;
        }
      }
      if (size > MAX_FILE_BYTES) {
        session.tell(say('file_too_large', '10 MB'));
        continue;
      }
      if (!this.files.some((each: PickedFile) => each.uri === file.uri) && !kept.some((each: PickedFile) => each.uri === file.uri)) {
        kept.push({ uri: file.uri, name: file.name, size: size });
      }
    }
    this.files = this.files.concat(kept).slice(0, MAX_CHAT_FILES);
  }

  private removeFile(uri: string): void {
    this.files = this.files.filter((each: PickedFile) => each.uri !== uri);
  }

  private reconnect(): void {
    const session = this.live();
    if (session.status === 'online') session.refresh();
    else if (session.current !== null) session.connect(session.current);
  }

  private noProjects(): boolean {
    return this.projects !== null && this.projects.length === 0;
  }

  // Codex's speed tier, which only a new conversation takes.
  private speedShown(): boolean {
    return !this.task() && this.pick.serviceTierChoices(this.session !== null && this.session.serviceTiersSupported()) !== null;
  }

  private sheetTitle(): string {
    if (this.sheet === 'projects') return say('projects');
    if (this.sheet === 'agent') return this.task() ? say('assignee') : say('agent');
    return startOptionTitle(this.sheet);
  }

  private projectChoices(): SheetChoice[] {
    const paths: string[] = (this.projects ?? []).slice();
    for (const path of this.picked) {
      if (paths.indexOf(path) < 0) paths.push(path);
    }
    return paths.map((path: string): SheetChoice => ({
      value: path, label: this.picked.length > 0 && this.picked[0] === path ? say('primary_project_name', folderName(path)) : folderName(path), detail: path
    }));
  }

  private agentChoices(): SheetChoice[] {
    return (this.agents ?? []).map((agent: string): SheetChoice => ({ value: agent, label: agentName(agent), detail: '' }));
  }

  @Builder
  Switch() {
    Row() {
      Segmented({
        values: ['conversation', 'task'], labels: [say('tab_conversations'), say('tab_tasks')], picked: this.kind,
        onPick: (kind: string) => this.switchTo(kind)
      })
    }
    .height('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  SheetContent() {
    if (this.sheet === 'projects') {
      Scroll() {
        Column({ space: Space.md }) {
          Text($r('app.string.projects_hint'))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
            .width('100%')
          ChoiceList({ choices: this.projectChoices(), current: this.picked, onPick: (path: string) => this.toggleProject(path) })
        }
        .width('100%')
        .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl })
      }
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .backgroundColor(this.colors.bg)
    } else if (this.sheet === 'agent') {
      Scroll() {
        Column() {
          ChoiceList({ choices: this.agentChoices(), current: [this.pick.agent ?? ''], onPick: (agent: string) => {
            if (agent !== this.pick.agent) this.pickAgent(agent);
            this.sheet = '';
          } })
        }
        .width('100%')
        .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xxl })
      }
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .backgroundColor(this.colors.bg)
    } else if (this.sheet.length > 0) {
      StartOptionSheet({
        pick: this.pick, session: this.session, picking: this.sheet, modes: this.task() ? runModesOf(this.pick.modes()) : [],
        onClose: () => {
          this.sheet = '';
        }
      })
    }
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
      ForEach(this.images, (picture: NewImage) => {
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
      }, (picture: NewImage) => picture.id)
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
        .backgroundColor(this.colors.sunken)
        .accessibilityText($r('app.string.uploading'))
      }
    }
    .width('100%')
  }

  // What to do: a task's title above, then the message or the details with its pictures and ＋.
  @Builder
  Writing() {
    if (this.task()) {
      TextInput({ text: this.title, placeholder: $r('app.string.task_title_placeholder') })
        .fontSize(15)
        .fontColor(this.colors.text)
        .placeholderColor(this.colors.text3)
        .backgroundColor(this.colors.raised)
        .borderRadius(Radius.control)
        .padding({ left: 14, right: 14 })
        .height(48)
        .maxLength(200)
        .defaultFocus(true)
        .accessibilityText($r('app.string.task_title_placeholder'))
        .onChange((value: string) => {
          this.title = value;
        })
    }
    Column({ space: Space.sm }) {
      if (!this.task() && this.suggestions.length > 0) {
        ComposerPickList({ suggestions: this.suggestions, onChoose: (pick: Suggestion) => this.choose(pick) })
      }
      TextArea({ text: this.text, controller: this.inputController, placeholder: this.task() ? $r('app.string.task_details_placeholder') : $r('app.string.what_to_do') })
        .fontSize(15)
        .lineHeight(22)
        .fontColor(this.colors.text)
        .placeholderColor(this.colors.text3)
        .backgroundColor(Color.Transparent)
        .padding(0)
        .constraintSize({ minHeight: 96, maxHeight: 220 })
        .defaultFocus(this.initial === 'conversation')
        .accessibilityText(this.task() ? $r('app.string.task_details_placeholder') : $r('app.string.what_to_do'))
        .onChange((value: string) => {
          if (this.caret >= this.text.length) this.caret = value.length;
          this.text = value;
          this.lookUp();
        })
        .onTextSelectionChange((start: number, end: number) => {
          this.caret = start === end ? end : -1;
          this.lookUp();
        })
      if (this.images.length > 0 || this.uploading > 0) {
        this.Pictures()
      }
      if (this.filesShown()) {
        Column({ space: Space.sm }) {
          ForEach(this.files, (file: PickedFile) => {
            FileCard({ name: file.name, bytes: file.size, cardWidth: 210, removable: true, onRemove: () => this.removeFile(file.uri) })
          }, (file: PickedFile) => file.uri)
        }
        .alignItems(HorizontalAlign.Start)
        .width('100%')
        .padding({ top: 5, right: 5 })
      }
      if (this.operates()) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.plus'))
            .fontSize(20)
            .fontColor([this.colors.textMuted])
        }
        .width(36)
        .height(36)
        .margin({ left: -6 })
        .backgroundColor(Color.Transparent)
        .enabled(this.plusEnabled())
        .opacity(this.plusEnabled() ? 1 : 0.5)
        .accessibilityText(this.filesTaken() ? $r('app.string.add_attachment') : $r('app.string.add_image'))
        .onClick(() => {
          this.add();
        })
        .bindSheet(this.addOpen && !this.locked, this.AddChoices(), sheetOptions($r('app.string.add_attachment'), this.colors, false, () => {
          this.addOpen = false;
          this.chosen();
        }))
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 14, right: 14, top: Space.md, bottom: Space.xs })
    .borderRadius(Radius.control)
    .backgroundColor(this.colors.raised)
  }

  // Where, by whom and how, as chips that wrap; each opens its sheet.
  @Builder
  Chips() {
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
      Chip({
        icon: $r('sys.symbol.folder'), label: say('project'), value: this.picked.length > 0 ? folderName(this.picked[0]) : '…',
        trailing: this.picked.length > 1 ? `+${this.picked.length - 1}` : '', maxWidth: this.rowWidth,
        onTap: () => {
          if (this.projects !== null) this.sheet = 'projects';
        }
      })
      if (!this.task() && this.worktreeOffered()) {
        Chip({ icon: $r('sys.symbol.plus_square_on_square'), value: say('new_worktree'), active: this.worktree, onTap: () => {
          this.worktree = !this.worktree;
        } })
      }
      // The mark says what the chip is; a task's still says who will do it.
      Chip({
        mark: this.pick.agent ?? '', label: this.task() ? say('assignee') : '', value: this.pick.agent !== null ? agentName(this.pick.agent) : '…',
        spoken: `${this.task() ? say('assignee') : say('agent')} ${this.pick.agent !== null ? agentName(this.pick.agent) : '…'}`, maxWidth: this.rowWidth,
        onTap: () => {
          if (this.agents !== null && this.agents.length > 0) this.sheet = 'agent';
        }
      })
      if (providerShown(this.session, this.pick)) {
        Chip({ label: say('provider'), value: providerName(this.session, this.pick), maxWidth: this.rowWidth, onTap: () => {
          this.sheet = 'provider';
        } })
      }
      if (this.pick.agent !== null && (this.pick.loading || (this.pick.models ?? []).length > 0)) {
        Chip({ icon: $r('sys.symbol.memory_module'), label: say('chip_model'), value: modelLabel(this.pick), maxWidth: this.rowWidth, onTap: () => {
          if ((this.pick.models ?? []).length > 0) this.sheet = 'model';
        } })
      }
      if (this.modeShown()) {
        Chip({ icon: $r('sys.symbol.checkmark_shield'), label: say('chip_mode'), value: modeName(this.pick.agent ?? '', this.pick.shownMode()), maxWidth: this.rowWidth,
          onTap: () => {
            this.sheet = 'mode';
          } })
      }
      if (this.pick.efforts().length > 0) {
        Chip({ icon: $r('sys.symbol.lightbulb'), label: say('chip_effort'), value: effortLabel(this.pick), maxWidth: this.rowWidth, onTap: () => {
          this.sheet = 'effort';
        } })
      }
      if (this.speedShown()) {
        Chip({ icon: $r('sys.symbol.bolt'), label: say('chip_speed'), value: serviceTierLabel(this.pick), maxWidth: this.rowWidth, onTap: () => {
          this.sheet = 'service_tier';
        } })
      }
    }
    .width('100%')
    .padding({ top: Space.xs })
    .onAreaChange((_: Area, area: Area) => {
      const width = Math.floor(Number(area.width));
      if (Math.abs(width - this.rowWidth) > 1) this.rowWidth = width;
    })
  }

  @Builder
  Notes() {
    if (this.agentsFailed) {
      Column({ space: Space.sm }) {
        Text($r('app.string.agents_unavailable'))
          .fontSize(Type.rowSub.size)
          .fontColor(this.colors.textMuted)
        ActionButton({ label: say('retry'), onTap: () => {
          this.loadAgents();
        } })
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
    } else if (this.agents !== null && this.agents.length === 0) {
      this.Muted(say('no_agents'))
    }
    if (this.noteShown()) {
      Text(this.pick.note().text)
        .fontSize(Type.meta.size)
        .lineHeight(Type.meta.line)
        .fontColor(this.pick.note().tone === 'danger' ? this.colors.danger : this.colors.waiting)
        .width('100%')
    }
    if (this.live().status === 'online' && !this.live().canOperate()) {
      this.Muted(say('view_only'))
    }
    if (!this.task() && this.live().status === 'online' && !this.live().defaultModeKnown) {
      this.Muted(say('syncing_permission_mode'))
    }
    if (!this.task() && this.worktree && this.worktreeOffered()) {
      this.Muted(this.picked.length > 1 ? say('worktrees_hint') : say('worktree_hint'))
    }
    if (!this.task() && this.worktree && !this.worktreeOffered()) {
      this.Muted(say('worktree_needs_git'))
    }
    if (this.task() && this.choice()) {
      Column({ space: 6 }) {
        // In a Row: the label's layout weight, made for a row, stretched it down a column to fill the page.
        Row() {
          SectionLabel({ title: say('start_way') })
        }
        .width('100%')
        Segmented({ values: ['plan', 'run'], labels: [say('plan_first'), say('execute_directly')], picked: this.start, wide: true, onPick: (start: string) => {
          this.start = start;
        } })
        Text(this.start === 'plan' ? $r('app.string.plan_first_hint') : $r('app.string.run_directly_hint'))
          .fontSize(Type.meta.size)
          .lineHeight(Type.meta.line)
          .fontColor(this.colors.text3)
          .padding({ left: 2, right: 2 })
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding({ top: Space.xs })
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
      Column() {
        Scroll() {
          Column({ space: Space.md }) {
            LinkBanner({
              status: this.live().status,
              onRetry: () => this.reconnect(),
              onPair: () => {
                if (this.pathStack !== null) this.pathStack.pushPathByName('pair', '');
              }
            })
            if (this.noProjects()) {
              EmptyState({ icon: $r('sys.symbol.folder'), title: say('no_recent_projects') })
            } else {
              this.Writing()
              this.Chips()
              this.Notes()
            }
          }
          .width('100%')
          .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: Space.lg })
        }
        .layoutWeight(1)
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        if (this.live().notice !== null) {
          // Why a start or a file did not go through: this page covers the tabs' own notice.
          Text(this.live().notice)
            .fontSize(13)
            .fontColor(this.colors.danger)
            .padding({ left: Space.inset, right: Space.inset, top: Space.xs, bottom: Space.xs })
            .width('100%')
            .onClick(() => this.live().dismissNotice())
        }
        if (!this.noProjects()) {
          Column() {
            ActionButton({
              label: this.task() ? say('create_task') : say('start'), kind: 'primary', busy: this.busy, disabled: !this.ready(),
              onTap: () => {
                this.submit();
              }
            })
          }
          .width('100%')
          .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: this.keyboard > 0 ? Space.sm : Space.sm + Space.xs })
          .border({ width: { top: 0.5 }, color: { top: this.colors.border } })
          .backgroundColor(this.colors.bg)
        }
      }
      .width('100%')
      .height('100%')
      .bindSheet(this.sheet.length > 0 && !this.locked, this.SheetContent(), sheetOptions(this.sheetTitle(), this.colors, this.sheet === 'projects' || this.sheet === 'model',
        () => {
          this.sheet = '';
        }))
    }
    .title({ builder: this.Switch(), height: 56 })
    .backgroundColor(this.colors.bg)
    .onReady((context: NavDestinationContext) => {
      this.pathStack = context.pathStack;
    })
  }
}
