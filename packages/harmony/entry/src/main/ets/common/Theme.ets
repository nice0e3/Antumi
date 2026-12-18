import { ConfigurationConstant, common } from '@kit.AbilityKit';
import { PaletteColors, paletteColors, paletteOf, themeModeOf } from '../model/palettes';
import { BackdropPainting, BackdropSettings, backdropPainting, surfaceShares, withAlpha } from '../model/backdrops';
import { MarkdownColors, MarkdownThemePack, markdownBaseOf, markdownThemeOf, pickedMarkdownColors } from '../model/markdown-themes';

// The phone's look, as the Android app's theme.ts: quiet neutrals, one warm accent for actions,
// colour for state. The palette, light or dark, the background and the Markdown theme are the
// user's (Settings → 外观), as on the desktop. What is in use is kept in AppStorage, which pages
// read through @StorageProp, so a change redraws whatever is on screen:
// - PALETTE_KEY: the colours; over a background, the page and card colours are see-through.
// - BACKDROP_KEY: what to paint behind the app (Backdrop below).
// - MARKDOWN_KEY: the colours replies are drawn in (MarkdownLook below).
export const PALETTE_KEY = 'antumi.palette';
export const BACKDROP_KEY = 'antumi.backdrop';
export const MARKDOWN_KEY = 'antumi.markdown';

// Behind the app: nothing, a gradient, or the user's picture (a file in the app's own storage).
export interface Backdrop {
  // none, preset or image
  kind: string;
  painting: BackdropPainting | null;
  image: string;
  opacity: number;
  blur: number;
  // cover or contain
  fit: string;
}

// A reply's look: the theme, and its colours with the palette's filled in where it keeps them.
export interface MarkdownLook {
  // The built-in theme it draws as: a theme of the user's draws as the one it starts from.
  theme: string;
  // Whether the app shows dark, for drawing other themes' colours in the mode on screen.
  dark: boolean;
  accent: string;
  secondary: string;
  onAccent: string;
}

let palette = 'terracotta';
let mode = 'system';
let markdownTheme = 'default';
let markdownPacks: MarkdownThemePack[] = [];
let backdrop: BackdropSettings = { mode: 'none', preset: 'aurora', opacity: 65, blur: 0, surfaceOpacity: 68, fit: 'cover' };
let backdropImage = '';
// The system's own mode. While the app pins one, the configuration reports the pin instead, so
// this is known only while following the system.
let systemDark = false;

function shownDark(): boolean {
  return mode === 'dark' || (mode === 'system' && systemDark);
}

function shownBackdrop(): Backdrop {
  const dark = shownDark();
  if (backdrop.mode === 'preset') {
    return { kind: 'preset', painting: backdropPainting(backdrop.preset, dark), image: '', opacity: backdrop.opacity / 100, blur: backdrop.blur, fit: backdrop.fit };
  }
  if (backdrop.mode === 'image' && backdropImage.length > 0) {
    return { kind: 'image', painting: null, image: backdropImage, opacity: backdrop.opacity / 100, blur: backdrop.blur, fit: backdrop.fit };
  }
  return { kind: 'none', painting: null, image: '', opacity: 1, blur: 0, fit: 'cover' };
}

function apply(): void {
  const dark = shownDark();
  const colors = paletteColors(palette, dark);
  const behind = shownBackdrop();
  if (behind.kind !== 'none') {
    // The background shows through the page and, less, through what sits on it.
    const shares = surfaceShares(backdrop.surfaceOpacity);
    colors.bg = withAlpha(colors.bg, shares.page);
    colors.surface = withAlpha(colors.surface, shares.surface);
    colors.raised = withAlpha(colors.raised, shares.raised);
    colors.userBubble = withAlpha(colors.userBubble, shares.raised);
  }
  AppStorage.setOrCreate<PaletteColors>(PALETTE_KEY, colors);
  AppStorage.setOrCreate<Backdrop>(BACKDROP_KEY, behind);
  const themed: MarkdownColors = pickedMarkdownColors(markdownTheme, markdownPacks, dark);
  AppStorage.setOrCreate<MarkdownLook>(MARKDOWN_KEY, {
    theme: markdownBaseOf(markdownTheme, markdownPacks),
    dark: dark,
    accent: themed.accent.length > 0 ? themed.accent : colors.accent,
    secondary: themed.secondary.length > 0 ? themed.secondary : (themed.accent.length > 0 ? themed.accent : colors.accent),
    onAccent: themed.onAccent.length > 0 ? themed.onAccent : colors.accentText
  });
}

// What the user picked, as the session keeps it.
export interface LookChoice {
  palette: string;
  themeMode: string;
  markdownTheme: string;
  markdownPacks: MarkdownThemePack[];
  backdrop: BackdropSettings;
  // The picture's path in the app's own storage, '' for none.
  backdropImage: string;
}

// At start, from what the user picked; then whenever the system's mode or the pick changes.
export function useTheme(context: common.UIAbilityContext, choice: LookChoice): void {
  palette = paletteOf(choice.palette);
  mode = themeModeOf(choice.themeMode);
  markdownPacks = choice.markdownPacks;
  markdownTheme = markdownThemeOf(choice.markdownTheme, markdownPacks);
  backdrop = choice.backdrop;
  backdropImage = choice.backdropImage;
  systemDark = context.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  pinColorMode(context);
  apply();
}

export function systemModeChanged(colorMode: ConfigurationConstant.ColorMode | undefined): void {
  // A pinned mode is reported back as it is: nothing to follow.
  if (colorMode === undefined || mode !== 'system') return;
  const dark = colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  if (dark === systemDark) return;
  systemDark = dark;
  apply();
}

export function showPalette(next: string): void {
  palette = paletteOf(next);
  apply();
}

export function showMarkdownTheme(next: string, packs: MarkdownThemePack[]): void {
  markdownPacks = packs;
  markdownTheme = markdownThemeOf(next, packs);
  apply();
}

export function showBackdrop(next: BackdropSettings, image: string): void {
  backdrop = next;
  backdropImage = image;
  apply();
}

export function showThemeMode(context: common.UIAbilityContext, next: string): void {
  const wasDark = shownDark();
  mode = themeModeOf(next);
  // Unpinned, the app takes the system's mode, and the configuration says so only if it differs
  // from the mode it had: until then, the system's is the one shown.
  if (mode === 'system') systemDark = wasDark;
  pinColorMode(context);
  apply();
}

// The system's own parts (status bar, dialogs, pickers) follow the mode the app shows.
function pinColorMode(context: common.UIAbilityContext): void {
  const pinned = mode === 'dark' ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK
    : mode === 'light' ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT : ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
  try {
    context.getApplicationContext().setColorMode(pinned);
  } catch (error) {
    console.info(`[antumi] colour mode not set: ${JSON.stringify(error)}`);
  }
}

// What is in use, for code outside a page; a page reads them through its own @StorageProp.
export function currentColors(): PaletteColors {
  return AppStorage.get<PaletteColors>(PALETTE_KEY) ?? paletteColors('terracotta', false);
}

export function currentBackdrop(): Backdrop {
  return AppStorage.get<Backdrop>(BACKDROP_KEY) ?? { kind: 'none', painting: null, image: '', opacity: 1, blur: 0, fit: 'cover' };
}

export function currentMarkdown(): MarkdownLook {
  const colors = currentColors();
  return AppStorage.get<MarkdownLook>(MARKDOWN_KEY) ?? { theme: 'default', dark: false, accent: colors.accent, secondary: colors.accent, onAccent: colors.accentText };
}

// Spacing, radii, bar heights and the type scale, as the Android app's theme.ts has them.
export class Space {
  static readonly xs: number = 4;
  static readonly sm: number = 8;
  static readonly md: number = 12;
  static readonly lg: number = 16;
  static readonly xl: number = 20;
  static readonly xxl: number = 24;
  // A page's side margin.
  static readonly inset: number = 16;
}

// control: buttons and fields; tile: small tiles and in-row buttons; group: a card of rows;
// floating: sheets and what floats. sm/md/lg/xl are the older names, kept for the pages not yet
// moved to the named ones.
export class Radius {
  static readonly control: number = 12;
  static readonly tile: number = 10;
  static readonly group: number = 16;
  static readonly floating: number = 24;
  static readonly pill: number = 999;
  static readonly sm: number = 8;
  static readonly md: number = 12;
  static readonly lg: number = 16;
  static readonly xl: number = 24;
}

// Fixed heights the layout around them counts on.
export class Bars {
  static readonly nav: number = 52;
  static readonly tab: number = 56;
}

export interface TypeStyle {
  size: number;
  line: number;
  // 400 to 700, as fontWeight takes a number.
  weight: number;
}

export class Type {
  static readonly pageTitle: TypeStyle = { size: 24, line: 30, weight: 700 };
  static readonly navTitle: TypeStyle = { size: 16, line: 22, weight: 600 };
  static readonly detailTitle: TypeStyle = { size: 20, line: 26, weight: 700 };
  static readonly rowTitle: TypeStyle = { size: 15, line: 20, weight: 500 };
  static readonly rowSub: TypeStyle = { size: 13, line: 18, weight: 400 };
  static readonly meta: TypeStyle = { size: 12, line: 16, weight: 400 };
  static readonly chatBody: TypeStyle = { size: 16, line: 24, weight: 400 };
  static readonly sectionLabel: TypeStyle = { size: 12, line: 16, weight: 600 };
  static readonly badge: TypeStyle = { size: 11, line: 14, weight: 600 };
  static readonly tabLabel: TypeStyle = { size: 11, line: 14, weight: 500 };
}
