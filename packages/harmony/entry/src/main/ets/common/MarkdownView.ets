import { common } from '@kit.AbilityKit';
import { MeasureOptions, MeasureUtils } from '@kit.ArkUI';
import { Block, ListItem, Run, parseMarkdown, plainText, safeMarkdownLink } from '../model/markdown';
import { TABLE_CELL_PADDING, fitColumns } from '../model/table-columns';
import { MARKDOWN_KEY, MarkdownLook, PALETTE_KEY, Radius, Space, currentColors, currentMarkdown } from './Theme';
import { PaletteColors } from '../model/palettes';
import { withAlpha } from '../model/backdrops';
import { brightMarkdownTheme } from '../model/markdown-themes';

// A short fingerprint of what a block or row shows, for its key: a list item is drawn again only
// when its key changes, and the same length is not the same text.
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function blockText(block: Block): string {
  const items = block.items.map((item: ListItem) => `${item.marker}${item.depth}${plainText(item.runs)}`).join('\n');
  const rows = block.rows.map((row: Run[][]) => row.map(plainText).join('|')).join('\n');
  const children = block.children.map((child: Block) => plainText(child.runs)).join('\n');
  const styles = block.runs.map((run: Run) => `${run.bold ? 1 : 0}${run.italic ? 1 : 0}${run.strike ? 1 : 0}${run.code ? 1 : 0}${run.link ?? ''}`).join('');
  return `${block.kind}${block.level}${plainText(block.runs)}${styles}${block.code}${block.language}${items}${rows}${block.aligns.join(',')}${children}`;
}

// A block's key with the look it is drawn in, so a change of theme draws it again.
function lookKey(block: Block, look: MarkdownLook): string {
  return `${look.theme}:${look.accent}:${fingerprint(blockText(block))}`;
}

// Parsed replies, kept by their text: a streaming reply re-parses only as it grows.
const parsed: Map<string, Block[]> = new Map<string, Block[]>();

function blocksOf(text: string): Block[] {
  const known = parsed.get(text);
  if (known !== undefined) return known;
  const made = parseMarkdown(text);
  if (parsed.size > 300) parsed.clear();
  parsed.set(text, made);
  return made;
}

const TABLE_FONT = 14;
// A column never squeezed below this, nor grown past it when the table is laid out unmeasured.
const TABLE_WRAP_MIN = 72;
const TABLE_CAP = 260;

function cellAlign(align: string): TextAlign {
  return align === 'center' ? TextAlign.Center : align === 'right' ? TextAlign.End : TextAlign.Start;
}

// An agent's reply drawn as native text: each block a Text, each styled run a Span, so it selects
// and copies as text and a screen reader reads it in order.
@Component
export struct MarkdownView {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MARKDOWN_KEY) look: MarkdownLook = currentMarkdown();
  @Prop text: string;
  @Prop muted: boolean = false;
  // The reply's width, for fitting its tables' columns; 0 until laid out.
  @State shownWidth: number = 0;
  private columns: Map<string, number[]> = new Map<string, number[]>();

  // Each column's width, every row alike: its widest cell on one line, fitted to the reply's width.
  private columnWidths(block: Block): number[] {
    const key = `${this.shownWidth}:${fingerprint(blockText(block))}`;
    const known = this.columns.get(key);
    if (known !== undefined) return known;
    const context = this.getUIContext();
    const measure: MeasureUtils = context.getMeasureUtils();
    const header = block.rows.length > 0 ? block.rows[0] : [];
    const natural: number[] = header.map((_: Run[], column: number) => {
      let widest = 0;
      block.rows.forEach((row: Run[][], rowIndex: number) => {
        if (column >= row.length) return;
        // A cell is one line of the table: its runs side by side, each in the font it is drawn in.
        let px = 0;
        for (const each of row[column]) {
          if (each.text.length === 0) continue;
          const options: MeasureOptions = {
            textContent: each.text,
            fontSize: each.code ? TABLE_FONT - 1.5 : TABLE_FONT,
            fontWeight: rowIndex === 0 || each.bold ? FontWeight.Bold : FontWeight.Normal
          };
          if (each.code) options.fontFamily = 'monospace';
          px += measure.measureText(options);
        }
        widest = Math.max(widest, context.px2vp(px));
      });
      // Two more for rounding, so a cell that fits is not wrapped by a fraction.
      return Math.ceil(widest) + TABLE_CELL_PADDING * 2 + 2;
    });
    const made = fitColumns(natural, this.shownWidth, TABLE_WRAP_MIN, TABLE_CAP);
    if (this.columns.size > 100) this.columns.clear();
    this.columns.set(key, made);
    return made;
  }

  // The bright themes (落日, 海盐, 霓虹) colour bold text, headings, list markers and table headers
  // with the accent, inline code with the second colour, and set quotes and code on a tint.
  private bright(): boolean {
    return brightMarkdownTheme(this.look.theme);
  }

  private tint(share: number): string {
    return withAlpha(this.look.accent, share);
  }

  private headingColor(level: number): string {
    if (this.muted) return this.colors.textMuted;
    if (!this.bright()) return this.colors.text;
    return level === 3 ? this.look.secondary : this.look.accent;
  }

  private openLink(link: string): void {
    const target = safeMarkdownLink(link);
    if (target === null) return;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    context.openLink(target).catch((error: Error) => console.error(`[antumi] open link failed: ${error.message}`));
  }

  @Builder
  Runs(runs: Run[], size: number, weight: FontWeight) {
    ForEach(runs, (each: Run) => {
      if (each.code) {
        Span(each.text)
          .fontFamily('monospace')
          .fontSize(size - 1.5)
          .fontColor(this.muted ? this.colors.textMuted : this.bright() ? this.look.secondary : this.colors.text)
          .textBackgroundStyle({ color: this.bright() ? this.tint(0.1) : this.colors.codeBg, radius: 4 })
      } else if (each.link !== null) {
        Span(each.text)
          .fontSize(size)
          .fontColor(this.look.accent)
          .fontWeight(each.bold ? FontWeight.Bold : weight)
          .decoration({ type: TextDecorationType.Underline, color: this.look.accent })
          .onClick(() => this.openLink(each.link!))
      } else {
        Span(each.text)
          .fontSize(size)
          .fontColor(this.muted ? this.colors.textMuted : each.bold && this.bright() ? this.look.accent : this.colors.text)
          .fontWeight(each.bold ? FontWeight.Bold : weight)
          .fontStyle(each.italic ? FontStyle.Italic : FontStyle.Normal)
          .decoration({ type: each.strike ? TextDecorationType.LineThrough : TextDecorationType.None })
      }
    }, (each: Run, index: number) => `${index}:${each.text.length}:${each.bold}${each.italic}${each.code}${each.link ?? ''}`)
  }

  @Builder
  Paragraph(runs: Run[], size: number, weight: FontWeight) {
    Text() {
      this.Runs(runs, size, weight)
    }
    .lineHeight(size * 1.55)
    .copyOption(CopyOptions.LocalDevice)
    .width('100%')
  }

  @Builder
  ListView(block: Block) {
    Column({ space: Space.xs }) {
      ForEach(block.items, (item: ListItem) => {
        Row({ space: Space.sm }) {
          Text(item.marker)
            .fontSize(16)
            .lineHeight(25)
            .fontColor(this.bright() ? this.look.accent : this.colors.text3)
            .constraintSize({ minWidth: 18 })
          Text() {
            this.Runs(item.runs, 16, FontWeight.Normal)
          }
          .lineHeight(25)
          .copyOption(CopyOptions.LocalDevice)
          .layoutWeight(1)
        }
        .alignItems(VerticalAlign.Top)
        .padding({ left: item.depth * 18 })
        .width('100%')
      }, (item: ListItem, index: number) => `${index}:${item.marker}:${item.depth}:${fingerprint(plainText(item.runs))}`)
    }
    .width('100%')
  }

  @Builder
  TableView(block: Block) {
    Scroll() {
      Column() {
        ForEach(block.rows, (row: Run[][], rowIndex: number) => {
          Row() {
            ForEach(row, (cell: Run[], column: number) => {
              Text() {
                this.Runs(cell, TABLE_FONT, rowIndex === 0 ? FontWeight.Bold : FontWeight.Normal)
              }
              .lineHeight(20)
              .width(this.columnWidths(block)[column] ?? TABLE_WRAP_MIN)
              .textAlign(cellAlign(block.aligns[column] ?? ''))
              .copyOption(CopyOptions.LocalDevice)
              .padding({ left: TABLE_CELL_PADDING, right: TABLE_CELL_PADDING, top: 6, bottom: 6 })
            }, (cell: Run[], column: number) => `${this.shownWidth}:${rowIndex}:${column}:${fingerprint(plainText(cell))}`)
          }
          // A cell shorter than one that wrapped starts at the top, as on the Android app.
          .alignItems(VerticalAlign.Top)
          .backgroundColor(rowIndex === 0 ? (this.bright() ? this.tint(0.08) : this.colors.codeBg) : Color.Transparent)
          .border({ width: { top: rowIndex === 0 ? 0 : 0.5 }, color: this.bright() ? this.tint(0.2) : this.colors.border })
        }, (row: Run[][], index: number) => `${this.shownWidth}:${index}:${fingerprint(row.map(plainText).join('|'))}`)
      }
      .alignItems(HorizontalAlign.Start)
      .border({ width: 0.5, color: this.bright() ? this.tint(0.2) : this.colors.border, radius: this.look.theme === 'newsprint' ? 0 : Radius.sm })
      .clip(true)
    }
    .scrollable(ScrollDirection.Horizontal)
    .scrollBar(BarState.Off)
    .align(Alignment.Start)
    .width('100%')
  }

  @Builder
  // A heading as the theme draws it: the size the level gives, and the theme's colour and rule.
  @Builder
  Heading(block: Block) {
    Column() {
      Text() {
        ForEach(block.runs, (each: Run) => {
          Span(each.text)
            .fontSize(this.headingSize(block.level))
            .fontWeight(this.look.theme === 'quiet' && block.level <= 1 ? FontWeight.Medium : FontWeight.Bold)
            .fontStyle(each.italic ? FontStyle.Italic : FontStyle.Normal)
            .fontFamily(each.code ? 'monospace' : '')
            .fontColor(this.sunsetBanner(block) ? this.look.onAccent : this.headingColor(block.level))
        }, (each: Run, index: number) => `${index}:${each.text.length}:${each.italic}${each.code}`)
      }
      .lineHeight(this.headingSize(block.level) * 1.4)
      .letterSpacing(this.look.theme === 'quiet' && block.level <= 1 ? 0.4 : 0)
      .copyOption(CopyOptions.LocalDevice)
      .width('100%')
    }
    .width('100%')
    .padding(this.headingPadding(block))
    .backgroundColor(this.headingBackground(block))
    .borderRadius(this.sunsetBanner(block) ? Radius.sm : 0)
    .border(this.headingBorder(block))
  }

  private headingSize(level: number): number {
    return level <= 1 ? 22 : level === 2 ? 19 : 17;
  }

  // 落日's first-level heading: a band of the accent with the text on it.
  private sunsetBanner(block: Block): boolean {
    return this.look.theme === 'sunset' && block.level <= 1 && !this.muted;
  }

  private headingBackground(block: Block): ResourceColor {
    if (this.sunsetBanner(block)) return this.look.accent;
    if (this.look.theme === 'neon' && block.level === 2) return this.tint(0.08);
    return Color.Transparent;
  }

  private headingPadding(block: Block): Padding {
    if (this.sunsetBanner(block)) return { left: Space.lg, right: Space.lg, top: Space.md, bottom: Space.md };
    if (this.look.theme === 'neon' && block.level === 2) return { left: Space.md, right: Space.md, top: Space.sm, bottom: Space.sm };
    if (this.look.theme === 'ocean' && block.level <= 1) return { top: Space.md, bottom: Space.md };
    if (block.level === 2 && (this.look.theme === 'newsprint' || this.bright())) return { bottom: Space.sm };
    if (this.look.theme === 'neon' && block.level <= 1) return { bottom: Space.md };
    return {};
  }

  private headingBorder(block: Block): BorderOptions {
    const none: BorderOptions = { width: 0 };
    if (this.muted) return none;
    if (this.look.theme === 'ocean' && block.level <= 1) return { width: { top: 3, bottom: 3 }, color: this.look.accent };
    if (this.look.theme === 'neon' && block.level <= 1) return { width: { bottom: 4 }, color: this.look.secondary };
    if (this.look.theme === 'neon' && block.level === 2) return { width: { left: 3 }, color: this.look.accent };
    if (this.look.theme === 'newsprint' && block.level === 2) return { width: { bottom: 3 }, color: this.colors.border, style: BorderStyle.Solid };
    if (this.bright() && block.level === 2) return { width: { bottom: 2 }, color: this.tint(0.4) };
    return none;
  }

  @Builder
  BlockView(block: Block) {
    if (block.kind === 'heading') {
      this.Heading(block)
    } else if (block.kind === 'code') {
      Column({ space: Space.xs }) {
        if (block.language.length > 0) {
          Text(block.language.toUpperCase())
            .fontSize(11)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.colors.text3)
        }
        Scroll() {
          Text(block.code)
            .fontFamily('monospace')
            .fontSize(13)
            .lineHeight(20)
            .fontColor(this.colors.text)
            .copyOption(CopyOptions.LocalDevice)
        }
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
        .align(Alignment.Start)
        .width('100%')
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding(Space.md)
      .borderRadius(this.look.theme === 'newsprint' ? 0 : Radius.md)
      .backgroundColor(this.bright() ? this.tint(0.06) : this.colors.codeBg)
      .border({ width: this.bright() ? 1 : 0, color: this.tint(0.2) })
    } else if (block.kind === 'quote') {
      Column({ space: Space.sm }) {
        ForEach(block.children, (child: Block) => {
          Text() {
            ForEach(child.kind === 'code' ? [] : child.runs, (each: Run) => {
              Span(each.text)
                .fontSize(16)
                .fontWeight(each.bold ? FontWeight.Bold : FontWeight.Normal)
                .fontStyle(each.italic || this.look.theme === 'newsprint' ? FontStyle.Italic : FontStyle.Normal)
                .fontFamily(each.code ? 'monospace' : '')
                .fontColor(this.bright() ? this.colors.text : this.colors.textMuted)
            }, (each: Run, index: number) => `${index}:${each.text.length}:${each.bold}${each.italic}${each.code}`)
          }
          .lineHeight(25)
          .copyOption(CopyOptions.LocalDevice)
          .width('100%')
        }, (child: Block, index: number) => `${index}:${fingerprint(blockText(child))}`)
      }
      .padding(this.bright() || this.look.theme === 'quiet' ? { left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.sm } : { left: Space.md })
      .backgroundColor(this.bright() ? this.tint(0.08) : this.look.theme === 'quiet' ? this.colors.codeBg : Color.Transparent)
      .borderRadius(this.look.theme === 'quiet' ? { topRight: Radius.sm, bottomRight: Radius.sm } : 0)
      .border({ width: { left: 3 }, color: this.bright() ? this.look.secondary : this.colors.border })
      .width('100%')
    } else if (block.kind === 'list') {
      this.ListView(block)
    } else if (block.kind === 'table') {
      this.TableView(block)
    } else if (block.kind === 'rule') {
      Divider()
        .color(this.colors.border)
        .margin({ top: Space.xs, bottom: Space.xs })
    } else {
      this.Paragraph(block.runs, 16, FontWeight.Normal)
    }
  }

  build() {
    Column({ space: Space.md }) {
      ForEach(blocksOf(this.text), (block: Block) => {
        this.BlockView(block)
      }, (block: Block, index: number) => `${index}:${lookKey(block, this.look)}`)
    }
    .alignItems(HorizontalAlign.Start)
    .width('100%')
    .onAreaChange((_: Area, area: Area) => {
      const width = Math.floor(Number(area.width));
      if (width > 0 && width !== this.shownWidth) this.shownWidth = width;
    })
  }
}
