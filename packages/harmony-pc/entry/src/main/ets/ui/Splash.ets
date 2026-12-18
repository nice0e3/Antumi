// The one buffer screen every native stage shares: the brand, an indeterminate progress ring and
// a single status line, centred on the page canvas. Tokens mirror the renderer's styles.css
// (--bg/--text/--info and friends) so the native screens sit in the same visual language as the
// app behind them; dark values come from resources/dark. `below` is where a stalled start adds
// its commands and buttons — a start still in progress shows none of them.

@Component
export struct Splash {
  status: string = '';
  hint: string = '';
  spinning: boolean = true;
  // Over the web the scrim stays translucent, so a reconnect reads as the app holding its place
  // rather than a different screen taking over.
  scrim: boolean = false;
  @BuilderParam below: () => void = this.nothing;

  @Builder
  nothing() {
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
      if (this.spinning) {
        LoadingProgress()
          .width(30)
          .height(30)
          .color($r('app.color.info_progress'))
          .margin({ top: 30, bottom: 6 })
      }
      if (this.status !== '') {
        Text(this.status)
          .fontSize(14)
          .fontColor($r('app.color.text_secondary'))
          .maxLines(4)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .margin({ top: this.spinning ? 0 : 30 })
      }
      if (this.hint !== '') {
        Text(this.hint)
          .fontSize(12)
          .fontColor($r('app.color.text_tertiary'))
          .margin({ top: 6 })
      }
      this.below()
    }
    .width('100%')
    .height('100%')
    .padding(24)
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
    .backgroundColor(this.scrim ? $r('app.color.overlay_scrim') : $r('app.color.page_background'))
  }
}
