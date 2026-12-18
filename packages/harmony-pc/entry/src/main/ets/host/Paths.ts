// The layout of ~/.antumi, spelled once so a change does not hunt four files. The app cannot
// test ArkTS, so the paths live in plain TypeScript and run in vitest; every file that builds
// or reads them imports from here.

export const ANTUMI_DIR_NAME = '.antumi';
export const LAUNCHER_NAME = 'antumi-host';

export function antumiDir(home: string): string {
  return `${home}/${ANTUMI_DIR_NAME}`;
}

export function launcherPath(home: string): string {
  return `${antumiDir(home)}/bin/${LAUNCHER_NAME}`;
}

export function hostFilePath(home: string): string {
  return `${antumiDir(home)}/host.json`;
}

export function runtimeDir(home: string): string {
  return `${antumiDir(home)}/runtime`;
}

export function versionsDir(home: string): string {
  return `${runtimeDir(home)}/versions`;
}
