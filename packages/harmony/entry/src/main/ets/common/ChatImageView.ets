import { common } from '@kit.AbilityKit';
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { fileIo } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { ChatImage } from '../model/chat';
import { ImageBytes, Session } from '../session/session';
import { say } from '../model/words';
import { PALETTE_KEY, Radius, Space, currentColors } from './Theme';
import { PaletteColors } from '../model/palettes';
import { LOCKED_KEY } from '../platform/AppLock';

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

// Decoded pictures, kept while the app runs, so a chat scrolled back does not read them again.
const decoded: Map<string, image.PixelMap> = new Map<string, image.PixelMap>();

async function pictureOf(bytes: ImageBytes): Promise<image.PixelMap> {
  const source = image.createImageSource(bytes.bytes.slice().buffer);
  try {
    return await source.createPixelMap();
  } finally {
    source.release();
  }
}

// A picture from the chat, read from the computer when first shown. A tap opens it full screen,
// where it pinches to zoom and saves to the gallery through the system's save button, which needs
// no photo permission.
@Component
export struct ChatImageView {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @Prop picture: ChatImage;
  @Prop longSide: number = 220;
  session: Session | null = null;
  @State pixels: image.PixelMap | null = null;
  @State failed: boolean = false;
  @State viewing: boolean = false;
  @State zoom: number = 1;
  @State lastZoom: number = 1;
  @State offsetX: number = 0;
  @State offsetY: number = 0;
  @State lastX: number = 0;
  @State lastY: number = 0;
  @State saved: string = '';
  private bytes: ImageBytes | null = null;

  aboutToAppear(): void {
    this.load();
  }

  private async load(): Promise<void> {
    const known = decoded.get(this.picture.id);
    if (known !== undefined) {
      this.pixels = known;
      return;
    }
    const session = this.session;
    if (session === null) return;
    try {
      const bytes = await session.image(this.picture.id);
      if (bytes === null) {
        this.failed = true;
        return;
      }
      this.bytes = bytes;
      const pixels = await pictureOf(bytes);
      decoded.set(this.picture.id, pixels);
      this.pixels = pixels;
    } catch (error) {
      console.error(`[antumi] image ${this.picture.id} failed: ${JSON.stringify(error)}`);
      this.failed = true;
    }
  }

  private shownWidth(): number {
    const ratio = this.picture.height > 0 ? this.picture.width / this.picture.height : 1;
    return ratio >= 1 ? this.longSide : Math.max(80, this.longSide * ratio);
  }

  private shownHeight(): number {
    const ratio = this.picture.width > 0 ? this.picture.height / this.picture.width : 1;
    return ratio >= 1 ? this.longSide : Math.max(80, this.longSide * ratio);
  }

  private resetZoom(): void {
    this.zoom = 1;
    this.lastZoom = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.lastX = 0;
    this.lastY = 0;
  }

  private async save(): Promise<void> {
    const session = this.session;
    if (session === null) return;
    try {
      const bytes = this.bytes ?? await session.image(this.picture.id);
      if (bytes === null) throw new Error('no bytes');
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const helper = photoAccessHelper.getPhotoAccessHelper(context);
      const uri = await helper.createAsset(photoAccessHelper.PhotoType.IMAGE, EXTENSIONS[bytes.mime] ?? 'png');
      const file = fileIo.openSync(uri, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE);
      try {
        fileIo.writeSync(file.fd, bytes.bytes.slice().buffer);
      } finally {
        fileIo.closeSync(file);
      }
      this.saved = say('saved_to_photos');
    } catch (error) {
      console.error(`[antumi] save to photos failed: ${JSON.stringify(error)}`);
      this.saved = say('save_to_photos_failed');
    }
    setTimeout(() => {
      this.saved = '';
    }, 2500);
  }

  @Builder
  Viewer() {
    Stack() {
      if (this.pixels !== null) {
        Image(this.pixels)
          .objectFit(ImageFit.Contain)
          .width('100%')
          .height('100%')
          .scale({ x: this.zoom, y: this.zoom })
          .translate({ x: this.offsetX, y: this.offsetY })
          .accessibilityText($r('app.string.chat_image'))
      }
      Row({ space: Space.sm }) {
        SaveButton({ icon: SaveIconStyle.FULL_FILLED, text: SaveDescription.SAVE_TO_GALLERY, buttonType: ButtonType.Capsule })
          .backgroundColor('#33FFFFFF')
          .fontColor(Color.White)
          .iconColor(Color.White)
          .onClick((event: ClickEvent, result: SaveButtonOnClickResult) => {
            if (result === SaveButtonOnClickResult.SUCCESS) this.save();
          })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(20)
            .fontColor([Color.White])
        }
        .width(40)
        .height(40)
        .backgroundColor('#33FFFFFF')
        .accessibilityText($r('app.string.close'))
        .onClick(() => {
          this.viewing = false;
        })
      }
      .position({ top: 48, right: Space.lg })
      if (this.saved.length > 0) {
        Text(this.saved)
          .fontSize(14)
          .fontColor(Color.White)
          .padding({ left: Space.lg, right: Space.lg, top: Space.sm, bottom: Space.sm })
          .borderRadius(Radius.pill)
          .backgroundColor('#33FFFFFF')
          .position({ bottom: 64 })
      }
    }
    .width('100%')
    .height('100%')
    // A picture is looked at against black, whatever the app's mode.
    .backgroundColor(Color.Black)
    .gesture(
      GestureGroup(GestureMode.Parallel,
        PinchGesture()
          .onActionUpdate((event: GestureEvent) => {
            this.zoom = Math.min(5, Math.max(1, this.lastZoom * event.scale));
          })
          .onActionEnd(() => {
            if (this.zoom <= 1.02) this.resetZoom();
            else this.lastZoom = this.zoom;
          }),
        PanGesture()
          .onActionUpdate((event: GestureEvent) => {
            if (this.lastZoom > 1) {
              this.offsetX = this.lastX + event.offsetX;
              this.offsetY = this.lastY + event.offsetY;
            }
          })
          .onActionEnd(() => {
            this.lastX = this.offsetX;
            this.lastY = this.offsetY;
          }),
        TapGesture({ count: 2 })
          .onAction(() => {
            if (this.lastZoom > 1) this.resetZoom();
            else {
              this.zoom = 2.5;
              this.lastZoom = 2.5;
            }
          })
      )
    )
  }

  build() {
    Stack() {
      if (this.pixels !== null) {
        Image(this.pixels)
          .objectFit(ImageFit.Cover)
          .width('100%')
          .height('100%')
      } else if (this.failed) {
        Text($r('app.string.image_unavailable'))
          .fontSize(12)
          .fontColor(this.colors.textMuted)
          .textAlign(TextAlign.Center)
          .padding(Space.sm)
      } else {
        LoadingProgress()
          .width(24)
          .height(24)
          .color(this.colors.textMuted)
      }
    }
    .width(this.shownWidth())
    .height(this.shownHeight())
    .borderRadius(Radius.md)
    .clip(true)
    .backgroundColor(this.colors.raised)
    .accessibilityText($r('app.string.chat_image'))
    .onClick(() => {
      if (this.pixels === null) {
        if (this.failed) {
          this.failed = false;
          this.load();
        }
        return;
      }
      this.resetZoom();
      this.viewing = true;
    })
    .bindContentCover(this.viewing && !this.locked, this.Viewer(), { modalTransition: ModalTransition.ALPHA, onDisappear: () => this.resetZoom() })
  }
}
