import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Space, Type, currentColors, showBackdrop, showMarkdownTheme, showPalette, showThemeMode } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { backdropSettingsOf } from '../model/backdrops';
import { MarkdownThemePack } from '../model/markdown-themes';
import { RowDivider } from '../common/ListGroup';

// What the look groups show beyond what is saved, shared between them: one group's defaults to
// compare ('colors', 'backdrop' or 'markdown'; '' for none), and a theme of the user's being made
// or edited, shown live until saved or dropped. Nothing saved changes until the user saves or
// resets. Kept in AppStorage so each group redraws on the others' changes.
export const COMPARING_KEY = 'antumi.look.comparing';
export const DRAFT_KEY = 'antumi.look.draft';

export function comparing(): string {
  return AppStorage.get<string>(COMPARING_KEY) ?? '';
}

export function draft(): MarkdownThemePack | null {
  return AppStorage.get<MarkdownThemePack | null>(DRAFT_KEY) ?? null;
}

export function setDraft(next: MarkdownThemePack | null): void {
  AppStorage.setOrCreate<MarkdownThemePack | null>(DRAFT_KEY, next);
}

function setComparing(group: string): void {
  AppStorage.setOrCreate<string>(COMPARING_KEY, group);
}

// What the theme state shows: the saved look, the defaults of the group being compared, or the
// draft theme over the saved library.
export function showLook(context: common.UIAbilityContext, session: Session): void {
  const group = comparing();
  const pack = draft();
  if (group === 'markdown') {
    showMarkdownTheme('default', session.markdownPacks);
  } else if (pack !== null) {
    const others = session.markdownPacks.filter((each: MarkdownThemePack) => each.id !== pack.id);
    showMarkdownTheme(`user:${pack.id}`, others.concat([pack]));
  } else {
    showMarkdownTheme(session.markdownTheme, session.markdownPacks);
  }
  if (group === 'backdrop') showBackdrop(backdropSettingsOf(null), '');
  else showBackdrop(session.backdrop, session.backdropImage);
  showPalette(group === 'colors' ? 'terracotta' : session.palette);
  showThemeMode(context, group === 'colors' ? 'system' : session.themeMode);
}

// A change saved: back to showing what is saved.
export function showSaved(context: common.UIAbilityContext, session: Session): void {
  setComparing('');
  showLook(context, session);
}

// Leaving the settings: what was only previewed goes, and the saved look shows again.
export function endLookPreview(context: common.UIAbilityContext, session: Session): void {
  if (comparing().length === 0 && draft() === null) return;
  setComparing('');
  setDraft(null);
  showLook(context, session);
}

// A group's last row, as on the desktop: how many of its settings differ from the default, a
// button to see the defaults without saving them, and one to go back to them.
@Component
export struct GroupFooter {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(COMPARING_KEY) comparing: string = '';
  @Prop group: string = '';
  @State version: number = 0;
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

  private compare(): void {
    setComparing(this.comparing === this.group ? '' : this.group);
    showLook(this.context(), this.live());
  }

  private reset(): void {
    setComparing('');
    this.live().resetGroup(this.group);
    showLook(this.context(), this.live());
  }

  build() {
    Column({ space: Space.sm }) {
      RowDivider(false, 14, this.colors.border)
      Row({ space: Space.md }) {
        Text(this.live().customizedCount(this.group) > 0 ? say('customized_count', this.live().customizedCount(this.group)) : say('customized_none'))
          .fontSize(Type.rowSub.size)
          .fontColor(this.colors.textMuted)
          .layoutWeight(1)
        if (this.live().customizedCount(this.group) > 0 || this.comparing === this.group) {
          Text(this.comparing === this.group ? $r('app.string.show_current') : $r('app.string.compare_defaults'))
            .fontSize(Type.rowSub.size)
            .fontWeight(600)
            .fontColor(this.colors.accent)
            .onClick(() => this.compare())
          Text($r('app.string.reset_group'))
            .fontSize(Type.rowSub.size)
            .fontWeight(600)
            .fontColor(this.colors.accent)
            .onClick(() => this.reset())
        }
      }
      .width('100%')
      .padding({ left: 14, right: 14 })
      if (this.comparing === this.group) {
        Text($r('app.string.comparing_defaults'))
          .fontSize(Type.meta.size)
          .fontColor(this.colors.waiting)
          .padding({ left: 14, right: 14 })
      }
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .padding({ bottom: Space.md })
  }
}
