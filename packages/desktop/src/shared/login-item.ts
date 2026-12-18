import { z } from 'zod'

export const LoginItemState = z.object({ supported: z.boolean(), enabled: z.boolean() })
export type LoginItemState = z.infer<typeof LoginItemState>

// Linux has no login item API in Electron: setLoginItemSettings does nothing there.
export function supportsLoginItem(platform: NodeJS.Platform): boolean {
  return platform === 'darwin' || platform === 'win32'
}

// On Windows `openAtLogin` stays true after the user turns the app off in Task Manager's Startup tab;
// `executableWillLaunchAtLogin` is what the OS will actually do.
export function launchesAtLogin(
  platform: NodeJS.Platform,
  settings: { openAtLogin: boolean; executableWillLaunchAtLogin?: boolean }
): boolean {
  return platform === 'win32' ? settings.executableWillLaunchAtLogin === true : settings.openAtLogin
}
