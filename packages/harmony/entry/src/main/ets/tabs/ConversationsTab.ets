import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { Conversation } from '../model/conversation';
import { ConversationSections, commandRoom, conversationSections, filterConversations, turnStart, waitingContext } from '../model/conversation-rows';
import { listedConversations, waitingCount } from '../model/listed-conversations';
import { listedProjects } from '../model/conversation-projects';
import { canArchiveConversation, canManageConversation } from '../model/conversation-actions';
import { SearchHit } from '../model/search-snippet';
import { Welcome } from '../link/pairing';
import { AgentProfile, conversationProfile } from '../model/agents';
import { RoutineSummary, groupedUnderRoutine } from '../model/routines';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { ListGroup, MoreRow } from '../common/ListGroup';
import { ConversationRow } from '../common/ConversationRow';
import { faceColorOf, faceIdOf, mascotOf } from '../common/AgentFace';
import { LinkBanner, TabTitle, TabRefresh } from '../common/TabPage';
import { ProjectFilter } from '../common/ProjectFilter';
import { ActionButton, ActionToast, EmptyState } from '../common/Ui';
import { SheetBody, sheetOptions } from '../common/Sheet';
import { LOCKED_KEY } from '../platform/AppLock';
import { arrival } from '../common/Motion';
import { NEEDS_YOU_HEIGHT } from '../common/NeedsYou';
import { confirmTap, tap } from '../platform/Haptics';

// Running conversations shown before the rest fold behind a row.
const RUNNING_SHOWN = 3;
// Room under the last row for the needs-you bar floating over it.
const BOTTOM_ROOM = 44 + Space.sm + Space.lg;
// How long typing rests before the chat text is searched.
const SEARCH_PAUSE_MS = 200;
const SEARCH_FIELD = 'conversation-search';

// The 会话 tab, as the Android app's ConversationsScreen: what waits on the user first, a plain
// approval answered right in its row, then what is at work, then the rest; narrowed by project or a
// search (the header's search button opens the field); a long press on a row of the user's own
// opens its archive and delete.
@Component
export struct ConversationsTab {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  // Whether the tab is what the user sees: timers tick and rings turn only then.
  @Prop shown: boolean = true;
  pathStack: NavPathStack = new NavPathStack();
  // Whether the search field is open, from the header's button; closing it clears the search.
  @Prop @Watch('searchToggled') searchOpen: boolean = false;
  onSearchClose: () => void = () => {};
  // Whether the list's 等你 section leaves out some of what waits, scrolled away above the top or
  // narrowed by a filter: the needs-you bar then floats over the tab.
  onWaitingHidden: (hidden: boolean) => void = () => {};
  @State version: number = 0;
  @State now: number = Date.now();
  // `${id}:${decision}` while that answer is on its way.
  @State busy: string = '';
  @State runningOpen: boolean = false;
  @State listWidth: number = 360;
  // The picked project's path, '' for all: kept while the app runs, dropped with its computer.
  @State project: string = '';
  @State query: string = '';
  // The text search's answer for the query shown, by conversation id: null until it answers.
  @State hits: Map<string, string> | null = null;
  @State searchFailed: boolean = false;
  // The conversation whose actions are open, '' for none; acting while its archive is on its way.
  @State selectedId: string = '';
  @State acting: boolean = false;
  // The conversation just archived, for its undo, '' for none.
  @State archivedId: string = '';
  @State archivedTitle: string = '';
  // Whether the needs-you bar floats over the tab (onWaitingHidden), for what rises above it.
  @State hidden: boolean = false;
  private scroller: Scroller = new Scroller();
  private waitingBottom: number = 0;
  private computerKey: string | null = null;
  private searchTimer: number = -1;
  // Bumped by each search asked: an answer for an older one is dropped.
  private searchRound: number = 0;
  // The link the shown answer came over: a new link asks again.
  private searchedOn: Welcome | null = null;
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;
  private clock: number = -1;
  private cached: ConversationSections | null = null;
  private cachedAt: string = '';

  aboutToAppear(): void {
    const session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    this.session = session;
    this.computerKey = session.current;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
      if (session.current !== this.computerKey) {
        this.computerKey = session.current;
        this.project = '';
      }
      // Typed while offline, or answered over a link since lost: asked again over this one.
      if (this.needle().length > 0 && this.searchTimer === -1 && session.status === 'online' && session.welcome !== this.searchedOn) this.search();
      this.reportWaiting();
    });
    this.version = session.version;
    // A second's tick for the running timers, while there are any to see; a minute's otherwise.
    this.clock = setInterval(() => {
      const now = Date.now();
      if (this.shown && (this.timing() || now - this.now >= 60000)) this.now = now;
    }, 1000);
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
    clearInterval(this.clock);
    clearTimeout(this.searchTimer);
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) {
      this.session = sessionFor(this.getUIContext().getHostContext() as common.UIAbilityContext);
    }
    return this.session;
  }

  // Worked out once per change of the session or the narrowing, however often the page reads it.
  private sections(): ConversationSections {
    const key = this.sectionsKey();
    if (this.cached === null || this.cachedAt !== key) {
      this.cached = conversationSections(this.matching());
      this.cachedAt = key;
    }
    return this.cached;
  }

  private sectionsKey(): string {
    return `${this.version}|${this.project}|${this.needle()}|${this.searchRound}|${this.hits === null ? -1 : this.hits.size}`;
  }

  // What the list may show at all: a routine's runs are reached from the routine, where the
  // computer offers routines (an older one lists them here), unless a search looks for them.
  private shownConversations(): Conversation[] {
    const session = this.live();
    const listed = listedConversations(session.conversations.values(), session.tasks);
    if (this.needle().length > 0) return listed;
    const routineIds = new Set<string>((session.routines ?? []).map((routine: RoutineSummary) => routine.id));
    return listed.filter((conversation: Conversation) => !groupedUnderRoutine(conversation, routineIds));
  }

  private matching(): Conversation[] {
    const hits = this.hits;
    return filterConversations(this.shownConversations(), this.project.length > 0 ? this.project : null, this.needle(),
      hits === null ? null : new Set<string>(Array.from(hits.keys())), this.live().tasks);
  }

  private projects(): string[] {
    const session = this.live();
    return listedProjects(listedConversations(session.conversations.values(), session.tasks), session.tasks);
  }

  private waitingTotal(): number {
    return waitingCount(this.live().conversations.values(), this.live().tasks);
  }

  private needle(): string {
    return this.query.trim();
  }

  private snippet(conversation: Conversation): string {
    const hits = this.hits;
    if (hits === null || this.needle().length === 0) return '';
    return hits.get(conversation.id) ?? '';
  }

  searchToggled(): void {
    if (!this.searchOpen) this.clearSearch();
  }

  private clearSearch(): void {
    clearTimeout(this.searchTimer);
    this.searchTimer = -1;
    this.searchRound += 1;
    this.query = '';
    this.hits = null;
    this.searchFailed = false;
    this.reportWaiting();
  }

  // Title and project narrow as the user types; the chat text is asked for after a pause.
  private typed(value: string): void {
    this.query = value;
    this.hits = null;
    this.searchFailed = false;
    clearTimeout(this.searchTimer);
    this.searchTimer = -1;
    this.searchRound += 1;
    this.searchedOn = null;
    if (this.needle().length > 0 && this.live().status === 'online') {
      this.searchTimer = setTimeout(() => {
        this.searchTimer = -1;
        this.search();
      }, SEARCH_PAUSE_MS);
    }
    this.reportWaiting();
  }

  private search(): void {
    const session = this.live();
    const needle = this.needle();
    if (needle.length === 0 || session.status !== 'online') return;
    this.searchRound += 1;
    const round = this.searchRound;
    this.searchedOn = session.welcome;
    this.hits = null;
    this.searchFailed = false;
    session.searchConversations(needle).then((hits: SearchHit[] | null) => {
      if (round !== this.searchRound) return;
      const found = new Map<string, string>();
      for (const hit of hits ?? []) found.set(hit.conversationId, hit.snippet);
      this.hits = found;
      this.searchFailed = hits === null;
      this.reportWaiting();
    });
  }

  // Archive and delete where the computer lets this phone, for a conversation of the user's own.
  private holdable(conversation: Conversation): boolean {
    return this.live().conversationActionsSupported() && canManageConversation(conversation);
  }

  private selected(): Conversation | null {
    if (this.selectedId.length === 0) return null;
    const conversation = this.live().conversations.get(this.selectedId);
    return conversation !== undefined && this.holdable(conversation) ? conversation : null;
  }

  private titleOf(conversation: Conversation): string {
    return conversation.title.length > 0 ? conversation.title : say('untitled');
  }

  private async archiveSelected(): Promise<void> {
    const conversation = this.selected();
    if (conversation === null || this.acting || !canArchiveConversation(conversation)) return;
    this.acting = true;
    const done = await this.live().archiveConversation(conversation.id);
    this.acting = false;
    if (!done) return;
    this.selectedId = '';
    this.archivedId = conversation.id;
    this.archivedTitle = this.titleOf(conversation);
  }

  private undoArchive(): void {
    const id = this.archivedId;
    this.archivedId = '';
    if (id.length > 0) this.live().unarchiveConversation(id);
  }

  // Asked first, as on Android: it takes the chat and its delegations, and cannot be undone.
  private remove(conversation: Conversation): void {
    const id = conversation.id;
    const computer = this.live().current;
    this.selectedId = '';
    this.getUIContext().showAlertDialog({
      title: $r('app.string.delete_conversation'),
      message: say('delete_conversation_confirm', this.titleOf(conversation)),
      primaryButton: { value: $r('app.string.close'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.delete_conversation'),
        fontColor: this.colors.danger,
        action: () => {
          // Not on another computer the phone switched to meanwhile.
          if (this.live().current === computer) this.live().deleteConversation(id);
        }
      }
    });
  }

  private pickProject(project: string): void {
    this.project = project;
    this.reportWaiting();
  }

  private timing(): boolean {
    return this.sections().running.some((conversation: Conversation) => turnStart(conversation) !== null);
  }

  private operates(): boolean {
    return this.live().canOperate();
  }

  private room(): number {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const scale = context.config.fontSizeScale ?? 1;
    return commandRoom(this.listWidth, scale);
  }

  private context(conversation: Conversation): string {
    return waitingContext(conversation, conversation.parentId !== null ? this.live().conversations.get(conversation.parentId) : undefined);
  }

  private profile(conversation: Conversation): AgentProfile | null {
    return conversationProfile(conversation, this.live().agents);
  }

  private open(conversation: Conversation): void {
    this.pathStack.pushPathByName('chat', conversation.id);
  }

  private async answer(conversation: Conversation, decision: string): Promise<void> {
    const request = conversation.request;
    if (request === null) return;
    confirmTap();
    this.busy = `${conversation.id}:${decision}`;
    await this.live().respond(conversation.id, request.requestId, decision, null, null, null);
    this.busy = '';
  }

  private busyFor(conversation: Conversation): string {
    return this.busy.startsWith(`${conversation.id}:`) ? this.busy.slice(conversation.id.length + 1) : '';
  }

  private reconnect(): void {
    const session = this.live();
    if (session.status === 'online') session.refresh();
    else if (session.current !== null) session.connect(session.current);
  }

  // The needs-you bar shows once the waiting section is above the top, or holds fewer than wait.
  private reportWaiting(): void {
    const shown = this.sections().waiting.length;
    const away = shown > 0 && this.scroller.currentOffset().yOffset > this.waitingBottom;
    const hidden = this.waitingTotal() > 0 && (away || shown < this.waitingTotal());
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.onWaitingHidden(hidden);
  }

  private rowKey(conversation: Conversation, index: number): string {
    return `${index === 0}:${conversation.id}:${conversation.updatedAt}:${conversation.title}:${conversation.turn}:${conversation.doing ?? ''}:` +
      `${conversation.request !== null ? conversation.request.requestId : ''}:${conversation.lastTurnState ?? ''}:${conversation.lastExitCode ?? ''}:` +
      `${this.now}:${this.busyFor(conversation)}:${this.shown}:${this.operates()}:${this.room()}:${this.context(conversation)}:${faceIdOf(this.profile(conversation))}:${this.snippet(conversation)}:${this.holdable(conversation)}`;
  }

  @Builder
  Line(conversation: Conversation, index: number) {
    ConversationRow({
      conversation: conversation,
      first: index === 0,
      ticking: this.shown,
      now: this.now,
      operates: this.operates(),
      room: this.room(),
      busy: this.busyFor(conversation),
      context: this.context(conversation),
      faceId: faceIdOf(this.profile(conversation)),
      mascot: mascotOf(this.profile(conversation)),
      faceColor: faceColorOf(this.profile(conversation)),
      snippet: this.snippet(conversation),
      holdable: this.holdable(conversation),
      onOpen: () => this.open(conversation),
      onHold: () => {
        this.selectedId = conversation.id;
      },
      onAnswer: (decision: string) => {
        this.answer(conversation, decision);
      }
    })
      .transition(arrival())
  }

  // Each section reads the conversations as it draws (a builder's arguments are taken once), so
  // a conversation that starts or stops running moves between them.
  @Builder
  WaitingRows() {
    ForEach(this.sections().waiting, (conversation: Conversation, index: number) => {
      this.Line(conversation, index)
    }, (conversation: Conversation, index: number) => this.rowKey(conversation, index))
  }

  @Builder
  RunningRows() {
    ForEach(this.runningOpen ? this.sections().running : this.sections().running.slice(0, RUNNING_SHOWN), (conversation: Conversation, index: number) => {
      this.Line(conversation, index)
    }, (conversation: Conversation, index: number) => this.rowKey(conversation, index))
    if (this.sections().running.length > RUNNING_SHOWN) {
      MoreRow({
        label: this.runningOpen ? say('show_fewer') : say('more_rows', this.sections().running.length - RUNNING_SHOWN),
        expanded: this.runningOpen,
        onTap: () => {
          this.runningOpen = !this.runningOpen;
        }
      })
    }
  }

  @Builder
  RecentRows() {
    ForEach(this.sections().recent, (conversation: Conversation, index: number) => {
      this.Line(conversation, index)
    }, (conversation: Conversation, index: number) => this.rowKey(conversation, index))
  }

  // While searching: offline, failed, or still asking the computer for the chat text; '' once it
  // answered.
  private searchNote(): string {
    if (this.live().status !== 'online') return say('search_offline');
    if (this.searchFailed) return say('search_conversations_failed');
    return this.hits === null ? say('searching_conversations') : '';
  }

  // Nothing to show, said only once it is known: online, and any text search answered.
  private nothing(): boolean {
    if (this.live().status !== 'online' || this.sections().waiting.length + this.sections().running.length + this.sections().recent.length > 0) return false;
    return this.needle().length === 0 || (this.hits !== null && !this.searchFailed);
  }

  @Builder
  SearchField() {
    Row({ space: Space.sm }) {
      SymbolGlyph($r('sys.symbol.magnifyingglass'))
        .fontSize(18)
        .fontColor([this.colors.text3])
      TextInput({ text: this.query, placeholder: say('search_conversations_placeholder') })
        .fontSize(15)
        .fontColor(this.colors.text)
        .placeholderColor(this.colors.text3)
        .backgroundColor(Color.Transparent)
        .padding(0)
        .height(44)
        .maxLength(200)
        .enterKeyType(EnterKeyType.Search)
        .layoutWeight(1)
        .id(SEARCH_FIELD)
        // Opened by the header's button, the field takes the keyboard at once, as on Android.
        .onAppear(() => {
          try {
            this.getUIContext().getFocusController().requestFocus(SEARCH_FIELD);
          } catch (error) {
            console.info(`[antumi] search field not focused: ${JSON.stringify(error)}`);
          }
        })
        .accessibilityText(say('search_conversations'))
        .onChange((value: string) => this.typed(value))
      SymbolGlyph($r('sys.symbol.xmark'))
        .fontSize(18)
        .fontColor([this.colors.textMuted])
        .responseRegion({ x: -12, y: -13, width: 42, height: 44 })
        .accessibilityText(say('clear_search'))
        .onClick(() => {
          tap();
          this.clearSearch();
          this.onSearchClose();
        })
    }
    .width('100%')
    .padding({ left: Space.md, right: Space.md })
    .borderRadius(Radius.control)
    .backgroundColor(this.colors.surface)
    .border({ width: 0.5, color: this.colors.border })
  }

  @Builder
  Actions() {
    SheetBody() {
      if (this.selected() !== null) {
        ActionButton({
          label: say('archive_conversation'),
          disabled: !canArchiveConversation(this.selected()!),
          busy: this.acting,
          onTap: () => {
            this.archiveSelected();
          }
        })
        if (!canArchiveConversation(this.selected()!)) {
          Text(say('archive_when_idle'))
            .fontSize(Type.meta.size)
            .lineHeight(Type.meta.line)
            .fontColor(this.colors.textMuted)
            .padding({ left: Space.xs })
        }
        ActionButton({
          label: say('delete_conversation'),
          kind: 'danger',
          disabled: this.acting,
          onTap: () => this.remove(this.selected()!)
        })
      }
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      this.Page()
      // Keyed by the conversation, so each archive starts its own few seconds.
      ForEach(this.archivedId.length > 0 ? [this.archivedId] : [], (id: string) => {
        ActionToast({
          text: say('archived_conversation', this.archivedTitle),
          action: say('undo'),
          onAction: () => this.undoArchive(),
          onDone: () => {
            if (this.archivedId === id) this.archivedId = '';
          }
        })
          .padding({ left: Space.md, right: Space.md, bottom: Space.sm + (this.hidden ? NEEDS_YOU_HEIGHT + Space.sm : 0) })
      }, (id: string) => id)
    }
    .width('100%')
    .height('100%')
    .bindSheet(this.selected() !== null && !this.locked, this.Actions(),
      sheetOptions(this.selected() !== null ? this.titleOf(this.selected()!) : '', this.colors, false, () => {
        this.selectedId = '';
      }))
  }

  @Builder
  Page() {
    TabRefresh({ pulls: this.live().status === 'online', refresh: () => this.live().refresh() }) {
      Scroll(this.scroller) {
        Column({ space: Space.lg }) {
          TabTitle({
            title: say('tab_conversations'),
            note: this.waitingTotal() > 0 ? say('waiting_note', this.waitingTotal()) : ''
          })
          LinkBanner({
            status: this.live().status,
            onRetry: () => this.reconnect(),
            onPair: () => this.pathStack.pushPathByName('pair', '')
          })
          if (this.searchOpen) {
            this.SearchField()
            if (this.needle().length > 0 && this.searchNote().length > 0) {
              Text(this.searchNote())
                .fontSize(Type.meta.size)
                .lineHeight(Type.meta.line)
                .fontColor(this.searchFailed ? this.colors.danger : this.colors.textMuted)
                .padding({ left: Space.xs })
                .accessibilityLevel('yes')
            }
          }
          ProjectFilter({ projects: this.projects(), project: this.project, onChange: (project: string) => this.pickProject(project) })
          if (this.sections().waiting.length > 0) {
            Column() {
              ListGroup({ title: say('section_waiting_label'), count: this.sections().waiting.length }) {
                this.WaitingRows()
              }
            }
            .onAreaChange((_: Area, area: Area) => {
              this.waitingBottom = Number(area.position.y) + Number(area.height);
            })
          }
          if (this.sections().running.length > 0) {
            ListGroup({ title: say('state_working'), count: this.sections().running.length }) {
              this.RunningRows()
            }
          }
          if (this.sections().recent.length > 0) {
            ListGroup({ title: say('section_recent') }) {
              this.RecentRows()
            }
          }
          if (this.nothing()) {
            // Two branches, since the state takes its icon once.
            if (this.needle().length > 0) {
              EmptyState({ icon: $r('sys.symbol.magnifyingglass'), title: say('no_search_matches') })
            } else {
              EmptyState({
                icon: $r('sys.symbol.ellipsis_message'),
                title: this.project.length > 0 ? say('no_project_conversations') : say('no_conversations'),
                body: this.project.length === 0 && this.operates() ? say('no_conversations_hint') : ''
              })
            }
          }
        }
        .width('100%')
        .padding({ left: Space.inset, right: Space.inset, top: Space.sm, bottom: BOTTOM_ROOM })
      }
      .width('100%')
      .height('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      .onAreaChange((_: Area, area: Area) => {
        const width = Number(area.width);
        if (width > 0 && Math.abs(width - this.listWidth) > 1) this.listWidth = width;
      })
      .onDidScroll(() => this.reportWaiting())
    }
  }
}
