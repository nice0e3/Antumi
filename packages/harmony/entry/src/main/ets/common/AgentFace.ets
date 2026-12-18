import { common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { FaceChoice, agentAvatar, agentAvatarXml, faceHash, sizedSvg } from '../model/agent-mascots';
import { PaletteColors } from '../model/palettes';
import { PALETTE_KEY, currentColors } from './Theme';
import { MOTION_KEY } from './Motion';
import { AgentTile, agentMark, markTint, hasAgentMark } from './Ui';
import { AgentProfile } from '../model/agents';

// A saved agent's face, as the desktop and the Android app draw it (model/agent-mascots.ts), in a
// ring saying what it does, as the Android app's ringed-avatar.tsx.
//
// The face exists only as SVG text. Image draws SVG from a file of the app's (file://, as the
// background picture is drawn), so each face is written once to the app's cache under a name that
// changes with its drawing, and drawn from there; where that fails the agent's mark stands in.

const written: Map<string, string> = new Map<string, string>();

// The face's file as a URI for Image; '' where it could not be written.
export function faceUri(context: common.Context, id: string, avatar: FaceChoice | null): string {
  const svg = sizedSvg(agentAvatarXml(id, avatar));
  const face = agentAvatar(id, avatar);
  const name = `face-${face.mascot}-${face.color}-${faceHash(svg).toString(36)}.svg`;
  const known = written.get(name);
  if (known !== undefined) return known;
  const path = `${context.cacheDir}/${name}`;
  try {
    if (!fileIo.accessSync(path)) {
      // Written whole under another name first: a face half written is never drawn.
      const partial = `${path}.partial`;
      const file = fileIo.openSync(partial, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(file.fd, svg);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(partial, path);
    }
    const uri = `file://${path}`;
    written.set(name, uri);
    return uri;
  } catch (error) {
    console.error(`[antumi] face not written: ${JSON.stringify(error)}`);
    return '';
  }
}

// A saved agent's face as FaceTile and RingedAvatar take it: '' throughout for none, the mark then
// standing in.
export function faceIdOf(profile: AgentProfile | null): string {
  return profile !== null ? profile.id : '';
}

export function mascotOf(profile: AgentProfile | null): string {
  return profile !== null && profile.avatar !== null ? profile.avatar.mascot : '';
}

export function faceColorOf(profile: AgentProfile | null): string {
  return profile !== null && profile.avatar !== null ? profile.avatar.color : '';
}

// An agent with a ring saying what it does: turning while it works, still in the waiting colour
// while it waits on the user, none when idle. A saved agent (faceId set) shows its face, frameless
// as on the desktop; an agent called as it is, its mark on a disc. animate: false holds the ring
// still, as reduced motion does, e.g. on a tab not shown.
@Component
export struct RingedAvatar {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(MOTION_KEY) @Watch('turn') motion: boolean = true;
  @Prop agent: string = '';
  // The saved agent's id, and the face the user picked for it ('' for the one its id gives).
  @Prop @Watch('draw') faceId: string = '';
  @Prop @Watch('draw') mascot: string = '';
  @Prop @Watch('draw') color: string = '';
  @Prop side: number = 40;
  // waiting, running, or '' for no ring
  @Prop @Watch('turn') status: string = '';
  @Prop @Watch('turn') animate: boolean = true;
  @State private uri: string = '';
  @State private failed: boolean = false;
  @State private angle: number = 0;

  aboutToAppear(): void {
    this.draw();
  }

  draw(): void {
    this.failed = false;
    if (this.faceId.length === 0) {
      this.uri = '';
      return;
    }
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const avatar: FaceChoice | null = this.mascot.length > 0 && this.color.length > 0 ? { mascot: this.mascot, color: this.color } : null;
    this.uri = faceUri(context, this.faceId, avatar);
  }

  // A zero-length animation to 0 takes over from the loop and ends it.
  turn(): void {
    if (this.status !== 'running' || !this.motion || !this.animate) {
      this.getUIContext().animateTo({ duration: 0 }, () => {
        this.angle = 0;
      });
      return;
    }
    this.angle = 0;
    this.getUIContext().animateTo({ duration: 2400, curve: Curve.Linear, iterations: -1 }, () => {
      this.angle = 360;
    });
  }

  private inset(): number {
    return Math.round(this.side * 0.11);
  }

  build() {
    Stack() {
      if (this.uri.length > 0 && !this.failed) {
        Image(this.uri)
          .width(this.side - this.inset() * 2)
          .height(this.side - this.inset() * 2)
          .objectFit(ImageFit.Contain)
          .draggable(false)
          .onError(() => {
            this.failed = true;
          })
      } else {
        Column() {
          if (hasAgentMark(this.agent)) {
            Image(agentMark(this.agent))
              .width(this.side * 0.4)
              .height(this.side * 0.4)
              .objectFit(ImageFit.Contain)
              .fillColor(markTint(this.agent, this.colors.text))
              .draggable(false)
          } else {
            Text(this.agent.slice(0, 1).toUpperCase())
              .fontSize(this.side * 0.32)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.colors.textMuted)
          }
        }
        .width(this.side - this.inset() * 2)
        .height(this.side - this.inset() * 2)
        .borderRadius(this.side / 2)
        .backgroundColor(this.colors.raised)
        .justifyContent(FlexAlign.Center)
      }
      if (this.status === 'waiting') {
        Circle()
          .width(this.side - this.side * 0.06)
          .height(this.side - this.side * 0.06)
          .fill(Color.Transparent)
          .stroke(this.colors.waiting)
          .strokeWidth(this.side * 0.055)
      } else if (this.status === 'running') {
        // A quarter of the ring in the running colour over its track, turning.
        Progress({ value: 25, total: 100, type: ProgressType.Ring })
          .width(this.side)
          .height(this.side)
          .color(this.colors.running)
          .backgroundColor(this.colors.borderStrong)
          .style({ strokeWidth: this.side * 0.055, shadow: false })
          .rotate({ angle: this.angle })
          .onAppear(() => this.turn())
      }
    }
    .width(this.side)
    .height(this.side)
    .accessibilityLevel('no-hide-descendants')
  }
}

// A saved agent's face where a row's meta line names who does it, else the agent's mark on its
// tile, as the Android app's AgentTile with a face.
@Component
export struct FaceTile {
  @Prop agent: string = '';
  // The saved agent's id, '' for an agent called as it is, and the face the user picked for it.
  @Prop @Watch('draw') faceId: string = '';
  @Prop @Watch('draw') mascot: string = '';
  @Prop @Watch('draw') color: string = '';
  @State private uri: string = '';
  @State private failed: boolean = false;

  aboutToAppear(): void {
    this.draw();
  }

  draw(): void {
    this.failed = false;
    if (this.faceId.length === 0) {
      this.uri = '';
      return;
    }
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const avatar: FaceChoice | null = this.mascot.length > 0 && this.color.length > 0 ? { mascot: this.mascot, color: this.color } : null;
    this.uri = faceUri(context, this.faceId, avatar);
  }

  build() {
    if (this.uri.length > 0 && !this.failed) {
      Image(this.uri)
        .width(14)
        .height(14)
        .objectFit(ImageFit.Contain)
        .draggable(false)
        .accessibilityLevel('no-hide-descendants')
        .onError(() => {
          this.failed = true;
        })
    } else {
      AgentTile({ agent: this.agent })
    }
  }
}
