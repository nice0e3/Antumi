import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { HdcdClient } from './HdcdClient';
import { hasAutostart, hasIncompleteAutostart, withAutostart, withoutAutostart } from './Autostart';
import { launcherPath } from './Paths';
import { HISHELL_WINDOW_ROOT, MINIMIZE_BUTTON, hishellWindowIn, minimizeCenterFor } from './HishellLayout';

// The two ends of the autostart link: the ~/.zshrc block, and the terminal app whose login shell
// reads it. The app owns neither process; it only writes the block and opens the window.

export const HISHELL_BUNDLE = 'com.huawei.hmos.hishell';
export const HISHELL_ABILITY = 'EntryAbility';

function rcPath(home: string): string {
  return `${home}/.zshrc`;
}

function exists(path: string): boolean {
  try {
    return fs.accessSync(path);
  } catch (error) {
    return false;
  }
}

// People commonly keep ~/.zshrc as a link into a dotfiles repo. No public API reads what a link
// points to, and renaming the link path would replace it with a regular file, so such an rc is
// left alone for the user to edit by hand. Reads follow the link on their own.
function isLinked(path: string): boolean {
  try {
    return fs.lstatSync(path).isSymbolicLink();
  } catch (error) {
    return false;
  }
}

const LINKED_RC = '~/.zshrc 是指向别处的链接，为避免把链接换成普通文件，未改动它；请手动加入 Antumi 标记块';
const INCOMPLETE_BLOCK = '~/.zshrc 里的 Antumi 标记块不完整（缺少结束行），为避免删掉其后的内容，未改动该文件；请手动修正后重试';

export function autostartInstalled(home: string): boolean {
  if (home === '') return false;
  try {
    return hasAutostart(fs.readTextSync(rcPath(home)));
  } catch (error) {
    return false;
  }
}

// Returns true when this call wrote the block. Only a rc that exists and reads is edited — a
// failed read throws rather than rewriting the file as if it were empty — and the replacement
// lands through a temp file, so a crash mid-write cannot leave half a shell config behind.
export function installAutostart(home: string): boolean {
  if (home === '') throw new Error('HOME is not set');
  const path = rcPath(home);
  if (isLinked(path)) throw new Error(LINKED_RC);
  let rc = '';
  if (exists(path)) {
    rc = fs.readTextSync(path);
  }
  if (hasIncompleteAutostart(rc)) throw new Error(INCOMPLETE_BLOCK);
  const next = withAutostart(rc);
  if (next === rc) return false;
  const tmp = `${path}.antumi-tmp`;
  const file = fs.openSync(tmp, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    fs.writeSync(file.fd, next);
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(tmp, path);
  return true;
}

// The way out of installAutostart: the same read-then-temp-then-rename care, so a crash mid-write
// cannot cost the user their shell config. Returns true when this call removed a block.
export function removeAutostart(home: string): boolean {
  if (home === '') throw new Error('HOME is not set');
  const path = rcPath(home);
  if (isLinked(path)) throw new Error(LINKED_RC);
  if (!exists(path)) return false;
  const rc = fs.readTextSync(path);
  if (hasIncompleteAutostart(rc)) throw new Error(INCOMPLETE_BLOCK);
  const next = withoutAutostart(rc);
  if (next === rc) return false;
  const tmp = `${path}.antumi-tmp`;
  const file = fs.openSync(tmp, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    fs.writeSync(file.fd, next);
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(tmp, path);
  return true;
}

// The launcher is rewritten on every launch, so removing it while the app is away costs nothing,
// and it leaves nothing for a stray login shell to run.
export function removeLauncher(home: string): void {
  const launcher = launcherPath(home);
  if (!exists(launcher)) return;
  try {
    fs.unlinkSync(launcher);
  } catch (error) {
    console.error(`[antumi] could not remove the exported launcher: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// No public API minimizes another app's window, injected key chords are filtered by the window
// layer, and HiShell ignores xterm's iconify escape. The way through is the title bar: its
// minimize button is a SceneBoard node in uitest's layout dump, reachable by an injected mouse
// click. One dump names both the window and its button, so a single round trip is enough.
// (hidumper's window list once answered this; its service dumps came back empty system-wide, so
// nothing here relies on it.)
const LAYOUT_PATH = '/data/local/tmp/antumi-term-layout.json';
const WINDOW_DUMP =
  `uitest dumpLayout -p ${LAYOUT_PATH} && grep -oE '${HISHELL_WINDOW_ROOT}' ${LAYOUT_PATH}; ` +
  `grep -oE '${MINIMIZE_BUTTON}' ${LAYOUT_PATH}; rm -f ${LAYOUT_PATH}`;
// Each dump round trip costs about a second and a half; the window lands shortly after aa start
// returns, so the first dump usually sees it and the rest cover a slow draw.
const MINIMIZE_ATTEMPTS = 8;
const MINIMIZE_RETRY_MS = 250;

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve: (value: void) => void) => setTimeout(resolve, ms));
}

async function minimizeOpenedWindow(client: HdcdClient): Promise<void> {
  for (let attempt = 0; attempt < MINIMIZE_ATTEMPTS; attempt++) {
    if (attempt > 0) await delay(MINIMIZE_RETRY_MS);
    const dump = await client.run(WINDOW_DUMP);
    const id = hishellWindowIn(dump.output);
    if (id === null) continue;
    const center = minimizeCenterFor(dump.output, id);
    if (center === null) continue;
    await client.run(`uinput -M -m ${center.x} ${center.y} -i 100 -c 0`);
    return;
  }
  // Silent here and the terminal stays on screen with no clue why; the dump chain breaking
  // (a system upgrade changing the layout tree) is exactly what this should make visible.
  console.error('[antumi] the terminal window could not be minimized: no window or button in the layout dump');
}

// startAbility has no deadline of its own; without one, a start that never settles would hold the
// waiting page past every budget the app keeps. Ten seconds is plenty for a window that opens at
// all, and shorter than the StartWatch (15s) that bounds the whole start.
const START_ABILITY_TIMEOUT_MS = 10000;

// HiShell opens a login shell, and that shell's ~/.zshrc block starts the host detached. hdcd —
// the device's own daemon, listening on loopback — starts it without stealing focus; the
// startAbility fallback keeps the old window-driven path for when hdcd is unreachable.
// A terminal this call opens, or restores from minimized, is minimized again. One the user was
// already working in is not spared: telling those apart needed hidumper's window list, which
// broke system-wide (empty dumps), so nothing is spared and the notice the block prints in the
// terminal says why it went to the background.
// Returns whether the terminal was opened; the waiting page must not claim it when both paths fail.
export async function openLoginShell(context: common.UIAbilityContext): Promise<boolean> {
  try {
    const client = new HdcdClient(context);
    const result = await client.run(`aa start -a ${HISHELL_ABILITY} -b ${HISHELL_BUNDLE}`);
    if (result.output.includes('start ability successfully')) {
      try {
        await minimizeOpenedWindow(client);
      } catch (error) {
        console.error(`[antumi] could not close the terminal window: ${error instanceof Error ? error.message : String(error)}`);
      }
      return true;
    }
    throw new Error(result.output.trim());
  } catch (error) {
    console.error(`[antumi] hdcd channel failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  let opened = false;
  const started = context.startAbility({ bundleName: HISHELL_BUNDLE, abilityName: HISHELL_ABILITY });
  const settled = started.then(
    () => {
      opened = true;
    },
    (error: Error) => {
      console.error(`[antumi] startAbility failed: ${error.message}`);
    }
  );
  await Promise.race([
    settled,
    new Promise<void>((resolve: (value: void) => void) => {
      setTimeout(resolve, START_ABILITY_TIMEOUT_MS);
    })
  ]);
  if (!opened) console.error('[antumi] the login shell did not open within the deadline');
  return opened;
}

// Opening HiShell takes the foreground; once the host answers, the app comes back with its content.
export async function focusSelf(context: common.UIAbilityContext): Promise<void> {
  await context.startAbility({
    bundleName: context.abilityInfo.bundleName,
    abilityName: context.abilityInfo.name
  });
}
