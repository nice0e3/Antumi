import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { ListGroup, SwitchRow } from '../common/ListGroup';
import { lockAvailable } from '../platform/AppLock';

// 安全: asking for a fingerprint, the face or the screen PIN when the app opens.
@Component
export struct SecurityGroup {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @State lockable: boolean = false;
  @State version: number = 0;
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.context());
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
    this.lockable = lockAvailable();
  }

  aboutToDisappear(): void {
    if (this.unsubscribe !== null) this.unsubscribe();
  }

  private context(): common.UIAbilityContext {
    return this.getUIContext().getHostContext() as common.UIAbilityContext;
  }

  private live(): Session {
    if (this.version < 0 || this.session === null) this.session = sessionFor(this.context());
    return this.session;
  }

  build() {
    ListGroup({ title: say('security'), footer: this.lockable ? '' : say('lock_unavailable') }) {
      SwitchRow({
        icon: $r('sys.symbol.lock'),
        title: say('lock_on_open'),
        isOn: this.live().lockOnOpen,
        disabled: !this.lockable,
        first: true,
        onChange: (on: boolean) => this.live().setLockOnOpen(on)
      })
    }
  }
}
