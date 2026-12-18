import { common } from '@kit.AbilityKit';
import { Session } from '../session/session';
import { say } from '../model/words';
import { sessionFor } from '../common/SessionPage';
import { PALETTE_KEY, Radius, Space, Type, currentColors } from '../common/Theme';
import { PaletteColors } from '../model/palettes';
import { Computer } from '../session/computers';
import { ListGroup, ListRow } from '../common/ListGroup';

// 当前电脑: the computer picked, its addresses, what it lets this phone do, and forgetting it.
@Component
export struct ThisComputerGroup {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  // After forgetting it: whatever was open over the page goes.
  onForgotten: () => void = () => {};
  @State version: number = 0;
  private session: Session | null = null;
  private unsubscribe: (() => void) | null = null;

  aboutToAppear(): void {
    const session = sessionFor(this.context());
    this.session = session;
    this.unsubscribe = session.subscribe(() => {
      this.version = session.version;
    });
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

  private forget(computer: Computer): void {
    this.getUIContext().showAlertDialog({
      title: $r('app.string.forget'),
      message: say('forget_confirm', computer.name),
      primaryButton: { value: $r('app.string.back'), action: () => {} },
      secondaryButton: {
        value: $r('app.string.forget'),
        fontColor: this.colors.danger,
        action: () => {
          this.live().forget(computer.key);
          this.onForgotten();
        }
      }
    });
  }

  @Builder
  Rows() {
    ListRow({
      icon: $r('sys.symbol.computer'),
      title: this.live().computer() !== null ? this.live().computer()!.name : '',
      subtitle: this.live().computer() !== null ? this.live().computer()!.hosts.join(' · ') : '',
      first: true
    })
    ListRow({
      icon: $r('sys.symbol.person'),
      title: say('access'),
      value: this.live().access() === 'operate' ? say('access_operate') : say('access_view')
    })
    ListRow({
      icon: $r('sys.symbol.xmark'),
      title: say('forget'),
      tone: 'danger',
      onTap: () => {
        const computer = this.live().computer();
        if (computer !== null) this.forget(computer);
      }
    })
  }

  build() {
    if (this.live().computer() !== null) {
      ListGroup({ title: say('this_computer') }) {
        this.Rows()
      }
    }
  }
}
