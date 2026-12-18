// Shown when the app has no host and no way to start one yet: the ~/.zshrc block is what lets a
// login shell bring the host up, so enabling it is the one-time setup the app cannot do silently.

@Component
export struct AutostartPage {
  message: string = '';
  onEnable: () => void = () => {};
  onSkip: () => void = () => {};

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
      Text('Antumi 的后台服务需要一个登录终端来启动。启用自动启动后，以后打开应用即可直接使用，不需要再运行命令。')
        .fontSize(14)
        .fontColor($r('app.color.text_secondary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 30 })
      Text('这会在 ~/.zshrc 中加入一小段设置：打开终端时如果服务没在运行，它会静默启动。')
        .fontSize(12)
        .fontColor($r('app.color.text_tertiary'))
        .textAlign(TextAlign.Center)
        .margin({ top: 8 })
      Button('启用并启动')
        .backgroundColor($r('app.color.accent_action'))
        .fontColor($r('app.color.accent_text'))
        .margin({ top: 24 })
        .onClick(() => this.onEnable())
      Button('暂不启用')
        .buttonStyle(ButtonStyleMode.TEXTUAL)
        .fontColor($r('app.color.text_secondary'))
        .margin({ top: 4 })
        .onClick(() => this.onSkip())
      if (this.message !== '') {
        Text(this.message)
          .fontSize(12)
          .fontColor($r('app.color.danger_text'))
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
