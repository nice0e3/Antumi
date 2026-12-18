// Parsing for the layout dump the auto-minimize chain clicks through: the terminal names itself
// in its window root, the title bar's minimize button names its window, and one dump holds both.
// Plain TypeScript so the patterns run under vitest; the ArkTS side runs the dump and clicks.

export const HISHELL_WINDOW_ROOT = '"bundleName":"com.huawei.hmos.hishell"[^{]*"hostWindowId":"[0-9]+"';
export const MINIMIZE_BUTTON =
  '"bounds":"\\[[0-9]+,[0-9]+\\]\\[[0-9]+,[0-9]+\\]"[^{]*"hostWindowId":"[0-9]+"[^{]*"id":"EnhanceMinimizeBtn"';

// A window on screen only: minimized windows are left out of the dump entirely, so a root here
// means the terminal is visible. Lines are matched one at a time — a greedy span across the whole
// output could read another window's id out of a button line.
export function hishellWindowIn(dump: string): number | null {
  for (const line of dump.split('\n')) {
    const match = line.match(/"bundleName":"com\.huawei\.hmos\.hishell"[^{]*"hostWindowId":"([0-9]+)"/);
    if (match !== null) return Number(match[1]);
  }
  return null;
}

export interface ClickPoint {
  x: number;
  y: number;
}

// The center of the given window's minimize button, when the dump holds one for it.
export function minimizeCenterFor(dump: string, id: number): ClickPoint | null {
  const pattern =
    new RegExp('"bounds":"\\[([0-9]+),([0-9]+)\\]\\[([0-9]+),([0-9]+)\\]"[^{]*"hostWindowId":"' + id + '"');
  for (const line of dump.split('\n')) {
    const match = line.match(pattern);
    if (match !== null) {
      return {
        x: Math.floor((Number(match[1]) + Number(match[3])) / 2),
        y: Math.floor((Number(match[2]) + Number(match[4])) / 2)
      };
    }
  }
  return null;
}
