import { folderName } from '../model/conversation';
import { projectDetail } from '../model/conversation-projects';
import { say } from '../model/words';
import { PaletteColors } from '../model/palettes';
import { LOCKED_KEY } from '../platform/AppLock';
import { PALETTE_KEY, currentColors } from './Theme';
import { Chip } from './Ui';
import { ChoiceList, SheetBody, SheetChoice, sheetOptions } from './Sheet';

// 全部 and a project chip over a list, as the Android app's project-filter.tsx: the chip opens the
// projects to narrow the list to, by folder name; picked, it shows the folder and a clear button.
// Shown only when there is a project to pick.

// How wide the picked project's chip grows before its name is cut short.
const PROJECT_CHIP_WIDTH = 220;

@Component
export struct ProjectFilter {
  @StorageProp(PALETTE_KEY) colors: PaletteColors = currentColors();
  @StorageProp(LOCKED_KEY) locked: boolean = false;
  @Prop projects: string[] = [];
  // The picked project's path, '' for all.
  @Prop project: string = '';
  onChange: (project: string) => void = () => {};
  @State private choosing: boolean = false;

  private choices(): SheetChoice[] {
    return this.projects.map((path: string): SheetChoice => ({ value: path, label: folderName(path), detail: projectDetail(path, this.projects) }));
  }

  @Builder
  Choices() {
    SheetBody() {
      ChoiceList({
        choices: this.choices(),
        current: this.project.length > 0 ? [this.project] : [],
        detailLines: 2,
        onPick: (path: string) => {
          this.choosing = false;
          this.onChange(path);
        }
      })
    }
  }

  build() {
    if (this.projects.length > 0) {
      Row({ space: 6 }) {
        Chip({ value: say('filter_all'), active: this.project.length === 0, onTap: () => this.onChange('') })
        // Two branches, not one chip, since a chip takes its icon once.
        if (this.project.length > 0) {
          Chip({
            icon: $r('sys.symbol.folder'),
            value: folderName(this.project),
            active: true,
            maxWidth: PROJECT_CHIP_WIDTH,
            clearLabel: say('clear_project_filter'),
            onTap: () => {
              this.choosing = true;
            },
            onClear: () => this.onChange('')
          })
        } else {
          Chip({
            value: say('project'),
            chevron: true,
            onTap: () => {
              this.choosing = true;
            }
          })
        }
      }
      .width('100%')
      .bindSheet(this.choosing && !this.locked, this.Choices(), sheetOptions(say('filter_by_project'), this.colors, true, () => {
        this.choosing = false;
      }))
    }
  }
}
