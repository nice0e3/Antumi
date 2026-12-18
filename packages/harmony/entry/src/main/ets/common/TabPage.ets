import { PALETTE_KEY, Radius, Space, Type, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { statusText } from './SessionPage';
import { ActionButton } from './Ui';
import { say } from '../model/words';

// What a tab's page has above its own rows, as the Android app's tab-screen.tsx: the large title
// (which scrolls with the rows, so they never slide under a title fixed above them) with the tab's
// note at its right, then where the link stands when it is not simply up. The computer button and
// the tab's actions are in the title bar above (pages/Index.ets).

@Component
export struct TabTitle {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop title: string = '';
  // A short word at the right, such as how many wait.
  @Prop note: string = '';

  build() {
    Row({ space: Space.sm }) {
      Text(this.title)
        .fontSize(Type.pageTitle.size)
        .lineHeight(Type.pageTitle.line)
        .fontWeight(Type.pageTitle.weight)
        .fontColor(this.colors.text)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (this.note.length > 0) {
        Text(this.note)
          .fontSize(Type.rowSub.size)
          .fontColor(this.colors.textMuted)
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Bottom)
    .padding({ left: Space.xs })
  }
}

// The link when it is not simply up, with what to do about it: retry while offline, pair again
// once revoked. status: the session's; '' or online draws nothing.
@Component
export struct LinkBanner {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @Prop status: string = '';
  onRetry: () => void = () => {};
  onPair: () => void = () => {};

  private shown(): boolean {
    return this.status === 'offline' || this.status === 'revoked' || this.status === 'connecting';
  }

  build() {
    if (this.shown()) {
      Column({ space: Space.sm }) {
        Row({ space: Space.sm }) {
          if (this.status === 'connecting') {
            LoadingProgress()
              .width(18)
              .height(18)
              .color(this.colors.textMuted)
          } else {
            SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
              .fontSize(18)
              .fontColor([this.status === 'revoked' ? this.colors.danger : this.colors.textMuted])
          }
          Text(statusText(this.status))
            .fontSize(14)
            .fontWeight(600)
            .fontColor(this.colors.text)
            .layoutWeight(1)
        }
        .width('100%')
        if (this.status === 'offline') {
          Text($r('app.string.offline_hint'))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
          ActionButton({ label: say('refresh'), compact: true, onTap: () => this.onRetry() })
        } else if (this.status === 'revoked') {
          Text($r('app.string.revoked_hint'))
            .fontSize(Type.rowSub.size)
            .lineHeight(Type.rowSub.line)
            .fontColor(this.colors.textMuted)
          ActionButton({ label: say('pair_computer'), compact: true, onTap: () => this.onPair() })
        }
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding(Space.md)
      .borderRadius(Radius.group)
      .backgroundColor(this.status === 'revoked' ? this.colors.dangerSoft : this.colors.surface)
    }
  }
}

// A tab's page pulled down to read everything again, as the Android app's tab-screen.tsx does
// with the session's refresh; offline it does not pull, the banner above offering to reconnect.
@Component
export struct TabRefresh {
  // Whether a pull refreshes: online only.
  @Prop pulls: boolean = true;
  refresh: () => Promise<void> = () => Promise.resolve();
  @BuilderParam content: () => void = noContent;
  @State private refreshing: boolean = false;

  build() {
    Refresh({ refreshing: $$this.refreshing }) {
      this.content()
    }
    .width('100%')
    .height('100%')
    .pullToRefresh(this.pulls)
    .onRefreshing(() => {
      this.refresh().then(() => {
        this.refreshing = false;
      }, () => {
        this.refreshing = false;
      });
    })
  }
}

@Builder
function noContent() {
}
