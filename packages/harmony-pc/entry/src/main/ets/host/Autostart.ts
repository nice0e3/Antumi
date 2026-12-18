// The app cannot run the host, and nothing on this device starts a process at boot on its own. A
// login shell does: the terminal app (HiShell) opens one, and it reads ~/.zshrc. This block rides
// there — detached, and idle when a host already answers (--autostart). The shell that starts the
// host tells the user what this terminal carries: the host lives in HiShell's cgroup, so closing
// the terminal stops Antumi until the app reopens it.
// Kept in plain TypeScript because the app cannot test ArkTS; the test lives in packages.
import { ANTUMI_DIR_NAME, LAUNCHER_NAME } from './Paths';

export const AUTOSTART_START = '# >>> antumi host autostart >>>';
export const AUTOSTART_END = '# <<< antumi host autostart <<<';

// The shell expands $HOME itself; the rest of the path is spelled by Paths.ts.
const LAUNCHER_IN_HOME = `$HOME/${ANTUMI_DIR_NAME}/bin/${LAUNCHER_NAME}`;

function block(): string {
  return [
    AUTOSTART_START,
    '# Written by Antumi: starts the host when a login shell opens, with no terminal of its own.',
    // `sh` runs the launcher by reading it; the export cannot give it an execute bit here.
    `if [ -f "${LAUNCHER_IN_HOME}" ]; then`,
    // Only the shell that starts the host speaks; a spare terminal the user opened stays quiet.
    '  if ! ps -ef 2>/dev/null | grep -q \'[b]ackend/host.mjs\'; then',
    '    echo "Antumi 需要此终端常驻后台运行，请保持此终端开启（可最小化）。"',
    '    echo "关闭此终端 Antumi 将无法正常使用；不再需要 Antumi 时可关闭它，下次打开 Antumi 应用会自动重启。"',
    '  fi',
    `  setsid nohup sh "${LAUNCHER_IN_HOME}" --autostart >/dev/null 2>&1 </dev/null &`,
    '  disown 2>/dev/null || true',
    'fi',
    AUTOSTART_END,
    ''
  ].join('\n');
}

export function hasAutostart(rc: string): boolean {
  const start = rc.indexOf(AUTOSTART_START);
  return start !== -1 && rc.indexOf(AUTOSTART_END, start) !== -1;
}

// A start marker with no end marker is a half-written block or a hand-edited one. Everything after
// it may be the user's, so nothing is rewritten: the app leaves the file alone and says why.
export function hasIncompleteAutostart(rc: string): boolean {
  const start = rc.indexOf(AUTOSTART_START);
  return start !== -1 && rc.indexOf(AUTOSTART_END, start) === -1;
}

// Appends the block, or replaces the one already there — a later version's block must reach a file
// an earlier one wrote. Replacing a complete block with identical text returns the file unchanged.
export function withAutostart(rc: string): string {
  const start = rc.indexOf(AUTOSTART_START);
  if (start === -1) {
    const separator = rc === '' || rc.endsWith('\n') ? '' : '\n';
    return `${rc}${separator}${block()}`;
  }
  const end = rc.indexOf(AUTOSTART_END, start);
  if (end === -1) return rc;
  const after = end + AUTOSTART_END.length;
  const tail = rc.startsWith('\n', after) ? after + 1 : after;
  return rc.slice(0, start) + block() + rc.slice(tail);
}

export function withoutAutostart(rc: string): string {
  const start = rc.indexOf(AUTOSTART_START);
  if (start === -1) return rc;
  const end = rc.indexOf(AUTOSTART_END, start);
  if (end === -1) return rc;
  const after = end + AUTOSTART_END.length;
  return rc.slice(0, start) + rc.slice(rc.startsWith('\n', after) ? after + 1 : after);
}
