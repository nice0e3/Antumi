import { common } from '@kit.AbilityKit';
import { openFullDiskSettings } from './FullDisk';

// Shown until the user grants full-disk access, which the host's node needs to reach harmonybrew
// and the project directories outside the sandbox.

@Component
export struct SetupPage {
  onGranted: () => void = () => {};
  @State busy: boolean = false;
  @State message: string = '';

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private async grant(): Promise<void> {
    this.busy = true;
    try {
      const granted = await openFullDiskSettings(this.context());
      this.message = granted ? '已授予全盘访问权限' : '尚未授予，请在系统设置中打开“所有文件”访问后返回';
      if (granted) this.onGranted();
    } catch (error) {
      this.message = `打开系统设置失败：${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column() {
      Image($r('app.media.start_icon'))
        .width(72)
        .height(72)
        .borderRadius(18)
        .margin({ bottom: 10 })
      Text('Antumi For HarmonyOS PC')
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_primary'))
      Text('Antumi 需要读取 harmonybrew 与项目目录。请在系统设置中授予“所有文件”访问权限后返回。')
        .fontSize(14)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 30 })
      Button('打开系统设置')
        .enabled(!this.busy)
        .backgroundColor($r('app.color.accent_action'))
        .fontColor($r('app.color.accent_text'))
        .margin({ top: 24 })
        .onClick(() => this.grant())
      if (this.message !== '') {
        Text(this.message)
          .fontSize(12)
          .fontColor($r('app.color.text_tertiary'))
          .margin({ top: 12 })
      }
    }
    .width('100%')
    .height('100%')
    .padding(32)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .backgroundColor($r('app.color.page_background'))
  }
}
