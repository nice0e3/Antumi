import { Suggestion } from '../model/mentions';
import { say } from '../model/words';
import { PaletteColors } from '../model/palettes';
import { withAlpha } from '../model/backdrops';
import { PALETTE_KEY, Radius, Space, currentColors } from './Theme';
import { dockIn } from './Motion';

@Component
export struct ComposerPickList {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop suggestions: Suggestion[] = [];
  onChoose: (pick: Suggestion) => void = () => {};
  // What the @word or /word offers, above the input: a tap puts it in.
  build() {
    List({ space: 0 }) {
      ForEach(this.suggestions, (pick: Suggestion) => {
        ListItem() {
          Row({ space: Space.sm }) {
            SymbolGlyph(this.pickIcon(pick.kind))
              .fontSize(16)
              .fontColor([pick.kind === 'agent' || pick.kind === 'squad' ? this.colors.accent : this.colors.textMuted])
            Column({ space: 1 }) {
              Text(pick.kind === 'skill' ? pick.text : pick.kind === 'command' || pick.kind === 'saved' ? `/${pick.name}` : pick.name)
                .fontSize(14)
                .fontFamily(pick.kind === 'file' || pick.kind === 'directory' ? 'monospace' : undefined)
                .fontColor(this.colors.text)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              if (pick.detail.length > 0) {
                Text(pick.detail)
                  .fontSize(12)
                  .fontColor(this.colors.textMuted)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)
            if (pick.kind === 'saved' || pick.kind === 'skill' || pick.kind === 'agent' || pick.kind === 'squad') {
              Text(this.pickTag(pick.kind))
                .fontSize(11)
                .fontColor(this.colors.text3)
            }
          }
          .width('100%')
          .padding({ left: Space.sm, right: Space.sm, top: 6, bottom: 6 })
          .accessibilityGroup(true)
          .onClick(() => this.onChoose(pick))
        }
      }, (pick: Suggestion) => `${pick.kind}:${pick.name}:${pick.detail}`)
    }
    .width('100%')
    .constraintSize({ maxHeight: 220 })
    .scrollBar(BarState.Off)
    .borderRadius(Radius.md)
    .backgroundColor(withAlpha(this.colors.raised, 0.6))
    .backgroundBlurStyle(BlurStyle.COMPONENT_THICK)
    .transition(dockIn())
  }

  private pickIcon(kind: string): Resource {
    if (kind === 'directory') return $r('sys.symbol.folder');
    if (kind === 'file') return $r('sys.symbol.doc_plaintext');
    if (kind === 'agent') return $r('sys.symbol.person');
    if (kind === 'squad') return $r('sys.symbol.person_2');
    if (kind === 'saved') return $r('sys.symbol.star');
    return $r('sys.symbol.chevron_right');
  }

  private pickTag(kind: string): string {
    if (kind === 'saved') return say('pick_saved');
    if (kind === 'skill') return say('pick_skill');
    if (kind === 'agent') return say('pick_agent');
    return say('pick_squad');
  }
}
