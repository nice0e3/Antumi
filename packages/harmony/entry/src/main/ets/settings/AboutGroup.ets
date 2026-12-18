import { bundleManager } from '@kit.AbilityKit';
import { say } from '../model/words';
import { PALETTE_KEY, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { ListGroup, ListRow } from '../common/ListGroup';

function appVersion(): string {
  try {
    return bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
  } catch {
    return '';
  }
}

// 关于: the app's version, then the line about where the phone connects.
@Component
export struct AboutGroup {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();

  build() {
    Column({ space: Space.lg }) {
      ListGroup({ title: say('about') }) {
        ListRow({ icon: $r('sys.symbol.info_circle'), title: say('app_name'), value: appVersion(), first: true })
      }
      Text($r('app.string.settings_footer'))
        .fontSize(Type.rowSub.size)
        .lineHeight(19)
        .fontColor(this.colors.textMuted)
        .textAlign(TextAlign.Center)
        .width('100%')
        .padding({ left: Space.md, right: Space.md })
    }
    .width('100%')
  }
}
