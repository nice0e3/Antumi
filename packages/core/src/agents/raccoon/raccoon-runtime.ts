import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { nodeLaunchHost, resolveCommand } from '@antumi/protocol/node'
import { Rejection } from '../../rejection'
import type { AgentDetection } from '../agent-adapter'
import { raccoonSignedIn } from './raccoon-home'

const execute = promisify(execFile)

// The desktop app's uninstall entry, by its installer's product code: some installers write the
// key with the GUID's braces and some without, so both spellings are looked for.
const WINDOWS_UNINSTALL = String.raw`Software\Microsoft\Windows\CurrentVersion\Uninstall`
const PRODUCT_CODES = ['{90a89ad7-4216-5774-8cbd-d2255d0e6f3b}', '90a89ad7-4216-5774-8cbd-d2255d0e6f3b'] as const

type Run = (file: string, args: string[]) => Promise<string>
const run: Run = async (file, args) => (await execute(file, args, { timeout: 5_000, windowsHide: true })).stdout

// Where the app was installed on Windows, per its uninstall entry for this user or the machine.
// A custom install may leave InstallLocation empty; its UninstallString and DisplayIcon both
// name a file inside the install, so the folder comes from whichever one it does name.
export async function windowsInstallLocations(read: Run = run): Promise<string[]> {
  const hives = [`HKCU\\${WINDOWS_UNINSTALL}`, `HKLM\\${WINDOWS_UNINSTALL}`, `HKLM\\${WINDOWS_UNINSTALL.replace('Software\\', 'Software\\WOW6432Node\\')}`]
  const keys = hives.flatMap((hive) => PRODUCT_CODES.map((code) => `${hive}\\${code}`))
  const printed = await Promise.all(keys.map((key) => read('reg', ['query', key]).then((out) => out, () => null)))
  const locations: string[] = []
  for (const out of printed) {
    if (!out) continue
    const value = (name: string) => new RegExp(`\\s${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)`).exec(out)?.[1]?.trim() ?? null
    const location = value('InstallLocation')
    if (location) {
      locations.push(location)
      continue
    }
    for (const name of ['UninstallString', 'DisplayIcon']) {
      const named = commandPath(value(name))
      const dir = named ? path.win32.dirname(named) : null
      if (dir) locations.push(dir)
    }
  }
  return [...new Set(locations)]
}

// The file an uninstall entry's command names, without its quotes or trailing arguments.
function commandPath(printed: string | null): string | null {
  if (!printed) return null
  const quoted = /^"([^"]+)"/.exec(printed)
  // Unquoted, the path may hold spaces (C:\Program Files\…): it ends at the file's extension.
  const file = quoted?.[1] ?? /^(.+?\.(?:exe|ico))(?=[\s,]|$)/i.exec(printed)?.[1] ?? printed.replace(/,-?\d+$/, '')
  return file.replace(/,-?\d+$/, '') || null
}

// The box-agent-acp the desktop app runs, where it may be: the app is never on PATH, and Linux has
// no app, only a box-agent-acp of its own on PATH.
export async function desktopRuntimes(platform: NodeJS.Platform, options: { home?: string; env?: NodeJS.ProcessEnv; read?: Run } = {}): Promise<{ executable: string; infoPlist?: string }[]> {
  const home = options.home ?? os.homedir()
  const env = options.env ?? process.env
  if (platform === 'darwin') {
    return ['/Applications', path.posix.join(home, 'Applications')].map((dir) => {
      const contents = path.posix.join(dir, '商汤小浣熊.app', 'Contents')
      return { executable: path.posix.join(contents, 'Resources', 'box-agent-runtime', 'bin', 'box-agent-acp'), infoPlist: path.posix.join(contents, 'Info.plist') }
    })
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, 'Programs', 'raccoonoffice-desktop')] : []
    const dirs = [...new Set([...await windowsInstallLocations(options.read), ...local])]
    return dirs.map((dir) => ({ executable: path.win32.join(dir, 'resources', 'box-agent-runtime', 'bin', 'box-agent-acp.exe') }))
  }
  return []
}

export async function findRaccoon(pathEnv: string, platform: NodeJS.Platform, runtimes?: { executable: string; infoPlist?: string }[]): Promise<{ executable: string; infoPlist?: string } | null> {
  const mode = platform === 'win32' ? constants.F_OK : constants.X_OK
  for (const runtime of runtimes ?? await desktopRuntimes(platform)) {
    if (await access(runtime.executable, mode).then(() => true, () => false)) return runtime
  }
  // Started without a shell, so on Windows only its .exe will do.
  const onPath = resolveCommand('box-agent-acp', '.', { PATH: pathEnv, PATHEXT: '.EXE' }, { ...nodeLaunchHost, platform })
  return onPath ? { executable: onPath } : null
}

export async function requireRaccoon(): Promise<string> {
  const found = await findRaccoon(process.env.PATH ?? '', process.platform)
  if (!found) throw new Rejection('raccoon-missing', '未找到商汤小浣熊，请安装商汤小浣熊桌面版后重新检测')
  return found.executable
}

// It has no --version: the app's version stands for it, read without starting anything.
export async function detectRaccoon(pathEnv: string, platform: NodeJS.Platform): Promise<AgentDetection> {
  const found = await findRaccoon(pathEnv, platform)
  if (!found) return { status: 'missing', version: null, path: null, signedIn: null }
  const version = found.infoPlist
    ? (await execute('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-expect', 'string', '-o', '-', found.infoPlist], { timeout: 1500, maxBuffer: 8192 }).catch(() => null))?.stdout.trim() || null
    : null
  return { status: 'ok', version, path: found.executable, signedIn: await raccoonSignedIn() }
}
