import { Backdrop, BACKDROP_KEY, currentBackdrop } from './Theme';
import { BackdropPainting, BackdropSpot } from '../model/backdrops';

// What the app sits on: the user's gradient or picture, at the strength and softness they set,
// filling the screen behind every page (the pages' own ground is see-through over it). Nothing at
// all while the background is off.
@Component
export struct BackdropView {
  @StorageProp(BACKDROP_KEY) backdrop: Backdrop = currentBackdrop();
  // The screen's size, for the spots' radius: a percentage radius is measured from no fixed side.
  @State longSide: number = 800;

  private stops(painting: BackdropPainting): Array<[ResourceColor, number]> {
    const out: Array<[ResourceColor, number]> = [];
    painting.base.forEach((color: string, index: number) => {
      out.push([color, index < painting.stops.length ? painting.stops[index] : 1]);
    });
    return out;
  }

  // A soft spot of colour fading out by its radius, as the desktop's radial gradients do.
  private spotStops(spot: BackdropSpot): Array<[ResourceColor, number]> {
    return [[spot.color, 0], [`#00${spot.color.slice(3)}`, 1]];
  }

  build() {
    if (this.backdrop.kind !== 'none') {
      Stack() {
        if (this.backdrop.kind === 'image') {
          Image(`file://${this.backdrop.image}`)
            .width('100%')
            .height('100%')
            .objectFit(this.backdrop.fit === 'contain' ? ImageFit.Contain : ImageFit.Cover)
            .draggable(false)
        } else if (this.backdrop.painting !== null) {
          Column()
            .width('100%')
            .height('100%')
            .linearGradient(this.backdrop.painting.sweep ? undefined : { angle: this.backdrop.painting.angle, colors: this.stops(this.backdrop.painting) })
            .sweepGradient(this.backdrop.painting.sweep ? { center: ['50%', '50%'], start: this.backdrop.painting.angle, colors: [
              [this.backdrop.painting.base[0], 0], [this.backdrop.painting.base[1], 0.25], [this.backdrop.painting.base[0], 0.5],
              [this.backdrop.painting.base[1], 0.75], [this.backdrop.painting.base[0], 1]
            ] } : undefined)
          ForEach(this.backdrop.painting.spots, (spot: BackdropSpot) => {
            Column()
              .width('100%')
              .height('100%')
              .radialGradient({ center: [`${spot.x * 100}%`, `${spot.y * 100}%`], radius: spot.r * this.longSide, colors: this.spotStops(spot) })
          }, (spot: BackdropSpot, index: number) => `${index}:${spot.x}:${spot.y}:${spot.color}:${this.longSide}`)
        }
      }
      .width('100%')
      .height('100%')
      .opacity(this.backdrop.opacity)
      .blur(this.backdrop.blur)
      .clip(true)
      .onAreaChange((_: Area, area: Area) => {
        const side = Math.max(Number(area.width), Number(area.height));
        if (side > 0 && Math.abs(side - this.longSide) > 1) this.longSide = side;
      })
      .accessibilityLevel('no')
      .hitTestBehavior(HitTestMode.None)
    }
  }
}
