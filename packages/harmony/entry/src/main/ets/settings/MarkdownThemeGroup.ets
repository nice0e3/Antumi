import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { MARKDOWN_KEY, MarkdownLook, PALETTE_KEY, Radius, Space, Type, currentColors, currentMarkdown } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { MARKDOWN_SAMPLE, MARKDOWN_THEMES, MarkdownThemePack, markdownBaseOf, markdownColors, pickedMarkdownColors,
  resolveMarkdownTheme } from '../model/markdown-themes';
import { MarkdownView } from '../common/MarkdownView';
import { ListGroup, ROW_PADDING, RowTile } from '../common/ListGroup';
import { DRAFT_KEY, GroupFooter, setDraft, showLook, showSaved } from './LookPreview';

// Markdown 主题: the desktop's themes for replies, a sample drawn as a reply is, and the user's own
// themes (「我的主题」) to pick, make, edit or remove; a theme being made shows live until saved.
@Component
export struct MarkdownThemeGroup {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MARKDOWN_KEY) look: MarkdownLook = currentMarkdown();
  @StorageProp(DRAFT_KEY) draft: MarkdownThemePack | null = null;
  @State version: number = 0;
  @State libraryNote: string = '';
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.context());
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) this.session = sessionFor(this.context());
    return this.session;
  }

  private pickMarkdownTheme(theme: string): void {
    this.live().setMarkdownTheme(theme);
    showSaved(this.context(), this.live());
  }

  // 「基于当前主题新建」: a copy of the theme in use (its own colours too), under a new name.
  private newTheme(): void {
    const session = this.live();
    const pack = resolveMarkdownTheme(session.markdownTheme, session.markdownPacks);
    const id = util.generateRandomUUID(false);
    setDraft(pack !== null
      ? { id: id, name: say('markdown_theme_copy', pack.name), description: pack.description, author: pack.author, base: pack.base,
          primaryLight: pack.primaryLight, primaryDark: pack.primaryDark, secondaryLight: pack.secondaryLight, secondaryDark: pack.secondaryDark }
      : { id: id, name: say('markdown_theme_new_name'), description: '', author: '', base: markdownBaseOf(session.markdownTheme, session.markdownPacks),
          primaryLight: '', primaryDark: '', secondaryLight: '', secondaryDark: '' });
    this.libraryNote = '';
    showSaved(this.context(), this.live());
  }

  private editTheme(pack: MarkdownThemePack): void {
    setDraft({
      id: pack.id, name: pack.name, description: pack.description, author: pack.author, base: pack.base,
      primaryLight: pack.primaryLight, primaryDark: pack.primaryDark, secondaryLight: pack.secondaryLight, secondaryDark: pack.secondaryDark
    });
    this.libraryNote = '';
    showSaved(this.context(), this.live());
  }

  // A change to the draft: a new object, so what shows it redraws.
  private changeDraft(change: (draft: MarkdownThemePack) => void): void {
    const now = this.draft;
    if (now === null) return;
    const next: MarkdownThemePack = {
      id: now.id, name: now.name, description: now.description, author: now.author, base: now.base,
      primaryLight: now.primaryLight, primaryDark: now.primaryDark, secondaryLight: now.secondaryLight, secondaryDark: now.secondaryDark
    };
    change(next);
    setDraft(next);
    showLook(this.context(), this.live());
  }

  private draftValid(): boolean {
    const draft = this.draft;
    if (draft === null || draft.name.trim().length === 0) return false;
    const colour = /^(#[0-9A-Fa-f]{6})?$/;
    return colour.test(draft.primaryLight) && colour.test(draft.primaryDark) && colour.test(draft.secondaryLight) && colour.test(draft.secondaryDark)
      && (draft.primaryLight.length === 0) === (draft.primaryDark.length === 0)
      && (draft.secondaryLight.length === 0) === (draft.secondaryDark.length === 0);
  }

  private saveDraft(): void {
    const draft = this.draft;
    if (draft === null || !this.draftValid()) return;
    const trimmed: MarkdownThemePack = {
      id: draft.id, name: draft.name.trim(), description: draft.description.trim(), author: draft.author.trim(), base: draft.base,
      primaryLight: draft.primaryLight.toUpperCase(), primaryDark: draft.primaryDark.toUpperCase(),
      secondaryLight: draft.secondaryLight.toUpperCase(), secondaryDark: draft.secondaryDark.toUpperCase()
    };
    if (!this.live().saveMarkdownPack(trimmed)) {
      this.libraryNote = say('markdown_theme_library_full', 24);
      return;
    }
    setDraft(null);
    this.libraryNote = say('markdown_theme_saved');
    showLook(this.context(), this.live());
  }

  private dropDraft(): void {
    setDraft(null);
    this.libraryNote = '';
    showLook(this.context(), this.live());
  }

  private removeTheme(pack: MarkdownThemePack): void {
    this.getUIContext().showAlertDialog({
      title: $r('app.string.markdown_theme_remove'),
      message: say('markdown_theme_remove_confirm', pack.name),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.markdown_theme_remove'),
        fontColor: this.colors.danger,
        action: () => {
          if (this.draft !== null && this.draft.id === pack.id) setDraft(null);
          this.live().removeMarkdownPack(pack.id);
          showLook(this.context(), this.live());
        }
      }
    });
  }

  // The theme's three colours in a small card, as the desktop's picker shows them.
  @Builder
  MarkdownSwatch(theme: string) {
    Column({ space: 3 }) {
      Row()
        .width(26)
        .height(9)
        .borderRadius(4.5)
        .backgroundColor(pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).accent.length > 0
          ? pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).accent : this.colors.accent)
      Row({ space: 3 }) {
        Circle()
          .width(9)
          .height(9)
          .fill(pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).secondary.length > 0
            ? pickedMarkdownColors(theme, this.live().markdownPacks, this.look.dark).secondary : this.colors.text)
        Circle()
          .width(9)
          .height(9)
          .fill(this.colors.textMuted)
      }
    }
    .padding(Space.sm)
    .borderRadius(Radius.sm)
    .backgroundColor(this.colors.raised)
  }

  @Builder
  Rows() {
    Column({ space: Space.md }) {
      Row({ space: Space.md }) {
        RowTile({ icon: $r('sys.symbol.doc_plaintext') })
        Text($r('app.string.markdown_theme_hint'))
          .fontSize(Type.rowSub.size)
          .lineHeight(Type.rowSub.line)
          .fontColor(this.colors.textMuted)
          .layoutWeight(1)
      }
      .width('100%')
      Grid() {
        ForEach(MARKDOWN_THEMES, (theme: string) => {
          GridItem() {
            Row({ space: Space.sm }) {
              this.MarkdownSwatch(theme)
              Text(say(`markdown_theme_${theme}`))
                .fontSize(14)
                .fontWeight(theme === this.live().markdownTheme ? FontWeight.Bold : FontWeight.Normal)
                .fontColor(this.colors.text)
                .layoutWeight(1)
            }
            .width('100%')
            .padding(Space.sm)
            .borderRadius(Radius.md)
            .backgroundColor(theme === this.live().markdownTheme ? this.colors.accentSoft : Color.Transparent)
            .border({ width: 1.5, color: theme === this.live().markdownTheme ? this.colors.accent : this.colors.border })
            .accessibilityGroup(true)
            .accessibilityText(`${say(`markdown_theme_${theme}`)}：${say(`markdown_theme_${theme}_description`)}`)
            .accessibilityDescription(theme === this.live().markdownTheme ? say('current') : '')
            .onClick(() => this.pickMarkdownTheme(theme))
          }
        }, (theme: string) => `${theme}:${theme === this.live().markdownTheme}`)
      }
      .columnsTemplate('1fr 1fr')
      .columnsGap(Space.sm)
      .rowsGap(Space.sm)
      .width('100%')
      .height(3 * 60 + 2 * Space.sm)
      Text(this.themeDescription())
        .fontSize(13)
        .fontColor(this.colors.textMuted)
      // The desktop's sample, drawn as a reply is, so the theme is seen as it will be.
      Column() {
        MarkdownView({ text: MARKDOWN_SAMPLE })
      }
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.md)
      .border({ width: 1, color: this.colors.border })
      .accessibilityText($r('app.string.markdown_theme_preview'))
      this.MyThemes()
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ left: ROW_PADDING, right: ROW_PADDING, top: 10, bottom: Space.md })
    GroupFooter({ group: 'markdown' })
  }

  // What the theme in use is like: a built-in one's description, or the user's own note.
  private themeDescription(): string {
    const pack = resolveMarkdownTheme(this.live().markdownTheme, this.live().markdownPacks);
    if (pack === null) return say(`markdown_theme_${markdownBaseOf(this.live().markdownTheme, [])}_description`);
    return pack.description.length > 0 ? pack.description : say('markdown_theme_custom');
  }

  // A colour for the draft: the light or dark accent, from a few to tap or typed as #RRGGBB.
  @Builder
  ColourField(title: ResourceStr, which: string) {
    Column({ space: Space.xs }) {
      Row({ space: Space.sm }) {
        Text(title)
          .fontSize(14)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Row()
          .width(22)
          .height(22)
          .borderRadius(11)
          .backgroundColor(/^#[0-9A-Fa-f]{6}$/.test(this.draftColour(which)) ? this.draftColour(which) : Color.Transparent)
          .border({ width: 1, color: this.colors.border })
        TextInput({ text: this.draftColour(which), placeholder: '#C2542D' })
          .width(120)
          .fontSize(14)
          .fontFamily('monospace')
          .maxLength(7)
          .backgroundColor(this.colors.raised)
          .onChange((value: string) => this.changeDraft((draft: MarkdownThemePack) => this.setDraftColour(draft, which, value.trim())))
      }
      .width('100%')
      Row({ space: Space.sm }) {
        ForEach(this.colourChoices(which), (colour: string) => {
          Circle()
            .width(24)
            .height(24)
            .fill(colour)
            .stroke(colour.toUpperCase() === this.draftColour(which).toUpperCase() ? this.colors.text : Color.Transparent)
            .strokeWidth(2)
            .accessibilityText(colour)
            .onClick(() => this.changeDraft((draft: MarkdownThemePack) => this.setDraftColour(draft, which, colour)))
        }, (colour: string) => `${which}:${colour}:${colour.toUpperCase() === this.draftColour(which).toUpperCase()}`)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  private draftColour(which: string): string {
    const draft = this.draft;
    if (draft === null) return '';
    return which === 'primaryDark' ? draft.primaryDark : which === 'secondaryLight' ? draft.secondaryLight
      : which === 'secondaryDark' ? draft.secondaryDark : draft.primaryLight;
  }

  private setDraftColour(draft: MarkdownThemePack, which: string, value: string): void {
    if (which === 'primaryDark') draft.primaryDark = value;
    else if (which === 'secondaryLight') draft.secondaryLight = value;
    else if (which === 'secondaryDark') draft.secondaryDark = value;
    else draft.primaryLight = value;
  }

  // The built-in themes' own colours for that slot, to start from.
  private colourChoices(which: string): string[] {
    const dark = which.endsWith('Dark');
    const secondary = which.startsWith('secondary');
    const out: string[] = [];
    for (const theme of MARKDOWN_THEMES) {
      const colours = markdownColors(theme, dark);
      const value = secondary ? colours.secondary : colours.accent;
      if (value.length > 0) {
        const hex = `#${value.slice(3)}`;
        if (out.indexOf(hex) < 0) out.push(hex);
      }
    }
    return out;
  }

  // Whether the draft sets its own colour of a kind ('primary' or 'secondary').
  private ownColour(kind: string): boolean {
    const draft = this.draft;
    if (draft === null) return false;
    return kind === 'secondary' ? draft.secondaryLight.length > 0 || draft.secondaryDark.length > 0 : draft.primaryLight.length > 0 || draft.primaryDark.length > 0;
  }

  private toggleOwnColour(kind: string, on: boolean): void {
    this.changeDraft((draft: MarkdownThemePack) => {
      const colours = pickedMarkdownColors(`user:${draft.id}`, [draft], false);
      const darkColours = pickedMarkdownColors(`user:${draft.id}`, [draft], true);
      const hex = (value: string, fallback: string): string => value.length > 0 ? `#${value.slice(3)}` : fallback;
      if (kind === 'secondary') {
        draft.secondaryLight = on ? hex(colours.secondary, '#923951') : '';
        draft.secondaryDark = on ? hex(darkColours.secondary, '#FFD174') : '';
      } else {
        draft.primaryLight = on ? hex(colours.accent, '#C2542D') : '';
        draft.primaryDark = on ? hex(darkColours.accent, '#E0754C') : '';
      }
    });
  }

  @Builder
  TextField(title: ResourceStr, value: string, limit: number, change: (value: string) => void) {
    Column({ space: Space.xs }) {
      Text(title)
        .fontSize(14)
        .fontColor(this.colors.text)
      TextInput({ text: value })
        .fontSize(14)
        .maxLength(limit)
        .backgroundColor(this.colors.raised)
        .onChange((next: string) => change(next))
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  // The draft being edited: its name, author and note, the theme it starts from, and its own
  // colours; the sample above shows it live.
  @Builder
  ThemeEditor() {
    Column({ space: Space.md }) {
      Text($r('app.string.markdown_theme_draft_hint'))
        .fontSize(13)
        .fontColor(this.colors.waiting)
      this.TextField($r('app.string.markdown_theme_name'), this.draft !== null ? this.draft.name : '', 80,
        (value: string) => this.changeDraft((draft: MarkdownThemePack) => {
          draft.name = value;
        }))
      this.TextField($r('app.string.markdown_theme_author'), this.draft !== null ? this.draft.author : '', 80,
        (value: string) => this.changeDraft((draft: MarkdownThemePack) => {
          draft.author = value;
        }))
      this.TextField($r('app.string.markdown_theme_summary'), this.draft !== null ? this.draft.description : '', 240,
        (value: string) => this.changeDraft((draft: MarkdownThemePack) => {
          draft.description = value;
        }))
      Column({ space: Space.xs }) {
        Text($r('app.string.markdown_theme_base'))
          .fontSize(14)
          .fontColor(this.colors.text)
        Scroll() {
          Row({ space: Space.sm }) {
            ForEach(MARKDOWN_THEMES, (theme: string) => {
              Text(say(`markdown_theme_${theme}`))
                .fontSize(13)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.draft !== null && this.draft.base === theme ? this.colors.accent : this.colors.text)
                .padding({ left: Space.md, right: Space.md, top: Space.xs, bottom: Space.xs })
                .borderRadius(Radius.pill)
                .backgroundColor(this.draft !== null && this.draft.base === theme ? this.colors.accentSoft : this.colors.raised)
                .onClick(() => this.changeDraft((draft: MarkdownThemePack) => {
                  draft.base = theme;
                }))
            }, (theme: string) => `${theme}:${this.draft !== null && this.draft.base === theme}`)
          }
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%')
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      Row({ space: Space.md }) {
        Text($r('app.string.markdown_theme_primary'))
          .fontSize(14)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.ownColour('primary') })
          .selectedColor(this.colors.accent)
          .accessibilityText($r('app.string.markdown_theme_primary'))
          .onChange((isOn: boolean) => this.toggleOwnColour('primary', isOn))
      }
      .width('100%')
      if (this.ownColour('primary')) {
        this.ColourField($r('app.string.theme_light'), 'primaryLight')
        this.ColourField($r('app.string.theme_dark'), 'primaryDark')
      }
      Row({ space: Space.md }) {
        Text($r('app.string.markdown_theme_secondary'))
          .fontSize(14)
          .fontColor(this.colors.text)
          .layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.ownColour('secondary') })
          .selectedColor(this.colors.accent)
          .accessibilityText($r('app.string.markdown_theme_secondary'))
          .onChange((isOn: boolean) => this.toggleOwnColour('secondary', isOn))
      }
      .width('100%')
      if (this.ownColour('secondary')) {
        this.ColourField($r('app.string.theme_light'), 'secondaryLight')
        this.ColourField($r('app.string.theme_dark'), 'secondaryDark')
      }
      if (!this.draftValid()) {
        Text($r('app.string.markdown_theme_invalid'))
          .fontSize(13)
          .fontColor(this.colors.danger)
      }
      Row({ space: Space.sm }) {
        Button($r('app.string.markdown_theme_save'))
          .enabled(this.draftValid())
          .backgroundColor(this.colors.accent)
          .fontColor(this.colors.accentText)
          .onClick(() => this.saveDraft())
        Button($r('app.string.markdown_theme_cancel'))
          .backgroundColor(this.colors.raised)
          .fontColor(this.colors.text)
          .onClick(() => this.dropDraft())
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding(Space.md)
    .borderRadius(Radius.md)
    .border({ width: 1, color: this.colors.accent })
  }

  // 「我的主题」: the user's own themes, to pick, edit or remove, and the button to make one.
  @Builder
  MyThemes() {
    Column({ space: Space.sm }) {
      Text($r('app.string.markdown_theme_library'))
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.colors.text)
      ForEach(this.live().markdownPacks, (pack: MarkdownThemePack) => {
        Row({ space: Space.sm }) {
          this.MarkdownSwatch(`user:${pack.id}`)
          Column({ space: 2 }) {
            Text(pack.name)
              .fontSize(14)
              .fontWeight(`user:${pack.id}` === this.live().markdownTheme ? FontWeight.Bold : FontWeight.Normal)
              .fontColor(this.colors.text)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            Text(pack.author.length > 0 ? pack.author : say(`markdown_theme_${pack.base}`))
              .fontSize(12)
              .fontColor(this.colors.textMuted)
              .maxLines(1)
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          .onClick(() => this.pickMarkdownTheme(`user:${pack.id}`))
          Text($r('app.string.edit'))
            .fontSize(13)
            .fontColor(this.colors.accent)
            .enabled(this.draft === null)
            .onClick(() => this.editTheme(pack))
          Text($r('app.string.markdown_theme_remove'))
            .fontSize(13)
            .fontColor(this.colors.danger)
            .enabled(this.draft === null)
            .onClick(() => this.removeTheme(pack))
        }
        .width('100%')
        .padding(Space.sm)
        .borderRadius(Radius.md)
        .backgroundColor(`user:${pack.id}` === this.live().markdownTheme ? this.colors.accentSoft : Color.Transparent)
        .border({ width: 1.5, color: `user:${pack.id}` === this.live().markdownTheme ? this.colors.accent : this.colors.border })
        .accessibilityDescription(`user:${pack.id}` === this.live().markdownTheme ? say('current') : '')
      }, (pack: MarkdownThemePack) => `${pack.id}:${pack.name}:${pack.base}:${pack.primaryLight}:${pack.secondaryLight}:${`user:${pack.id}` === this.live().markdownTheme}`)
      if (this.live().markdownPacks.length === 0) {
        Text($r('app.string.markdown_theme_library_empty'))
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
      if (this.draft === null) {
        Button($r('app.string.markdown_theme_create'))
          .backgroundColor(this.colors.raised)
          .fontColor(this.colors.text)
          .onClick(() => this.newTheme())
      } else {
        this.ThemeEditor()
      }
      if (this.libraryNote.length > 0) {
        Text(this.libraryNote)
          .fontSize(13)
          .fontColor(this.colors.textMuted)
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
  }

  build() {
    ListGroup({ title: say('markdown_theme') }) {
      this.Rows()
    }
  }
}
