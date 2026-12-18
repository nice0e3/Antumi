import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { desktopRuntimes, findRaccoon, windowsInstallLocations } from './raccoon-runtime'

describe('finding box-agent-acp', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-raccoon-runtime-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('reads where the Windows app was installed from its uninstall entry', async () => {
    const asked: string[][] = []
    const locations = await windowsInstallLocations(async (file, args) => {
      asked.push([file, ...args])
      if (args[1]!.startsWith('HKCU')) return '\r\nHKEY_CURRENT_USER\\Software\\...\r\n    InstallLocation    REG_SZ    D:\\Apps\\raccoonoffice-desktop\r\n\r\n'
      throw new Error('ERROR: The system was unable to find the specified registry key or value.')
    })
    expect(locations).toEqual(['D:\\Apps\\raccoonoffice-desktop'])
    expect(asked[0]).toEqual(['reg', 'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{90a89ad7-4216-5774-8cbd-d2255d0e6f3b}'])
    expect(asked.some((each) => each[2]!.includes('Software\\WOW6432Node\\Microsoft'))).toBe(true)
    expect(asked.some((each) => each[2]!.endsWith('Uninstall\\90a89ad7-4216-5774-8cbd-d2255d0e6f3b'))).toBe(true)
  })

  it('finds a custom install whose entry has no braces and no InstallLocation', async () => {
    const locations = await windowsInstallLocations(async (_file, args) => {
      if (args[1]!.includes('{90a89ad7')) throw new Error('ERROR: The system was unable to find the specified registry key or value.')
      return [
        'HKEY_LOCAL_MACHINE\\Software\\...\\Uninstall\\90a89ad7-4216-5774-8cbd-d2255d0e6f3b',
        '    DisplayName    REG_SZ    商汤小浣熊',
        '    UninstallString    REG_SZ    "D:\\Apps\\raccoonoffice-desktop\\@raccoonoffice-desktop\\Uninstall 商汤小浣熊.exe" /allusers',
        '    DisplayIcon    REG_SZ    D:\\Apps\\raccoonoffice-desktop\\@raccoonoffice-desktop\\uninstallerIcon.ico'
      ].join('\r\n')
    })
    expect(locations).toEqual(['D:\\Apps\\raccoonoffice-desktop\\@raccoonoffice-desktop'])
  })

  it('reads an unquoted uninstall path that holds spaces', async () => {
    const locations = await windowsInstallLocations(async (_file, args) => {
      if (args[1]!.includes('{90a89ad7') || !args[1]!.startsWith('HKLM\\Software\\Microsoft')) throw new Error('ERROR: The system was unable to find the specified registry key or value.')
      return [
        '    UninstallString    REG_SZ    C:\\Program Files\\Raccoon Office\\Uninstall 商汤小浣熊.exe /allusers',
        '    DisplayIcon    REG_SZ    C:\\Program Files\\Raccoon Office\\商汤小浣熊.exe,0'
      ].join('\r\n')
    })
    expect(locations).toEqual(['C:\\Program Files\\Raccoon Office'])
  })

  it('looks in the app\'s runtime on macOS and Windows, never in an author\'s folders', async () => {
    expect(await desktopRuntimes('darwin', { home: '/Users/me' })).toEqual([
      { executable: '/Applications/商汤小浣熊.app/Contents/Resources/box-agent-runtime/bin/box-agent-acp', infoPlist: '/Applications/商汤小浣熊.app/Contents/Info.plist' },
      { executable: '/Users/me/Applications/商汤小浣熊.app/Contents/Resources/box-agent-runtime/bin/box-agent-acp', infoPlist: '/Users/me/Applications/商汤小浣熊.app/Contents/Info.plist' }
    ])
    expect(await desktopRuntimes('win32', { env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, read: async () => '    InstallLocation    REG_SZ    D:\\Apps\\Raccoon\n' })).toEqual([
      { executable: 'D:\\Apps\\Raccoon\\resources\\box-agent-runtime\\bin\\box-agent-acp.exe' },
      { executable: 'C:\\Users\\me\\AppData\\Local\\Programs\\raccoonoffice-desktop\\resources\\box-agent-runtime\\bin\\box-agent-acp.exe' }
    ])
    expect(await desktopRuntimes('linux')).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('takes the app\'s runtime first, then one on PATH', async () => {
    const app = path.join(root, 'app', 'box-agent-acp')
    const bin = path.join(root, 'bin')
    mkdirSync(path.dirname(app), { recursive: true })
    mkdirSync(bin)
    writeFileSync(path.join(bin, 'box-agent-acp'), '')
    chmodSync(path.join(bin, 'box-agent-acp'), 0o755)
    expect(await findRaccoon(bin, process.platform, [{ executable: app }])).toEqual({ executable: path.join(bin, 'box-agent-acp') })
    writeFileSync(app, '')
    chmodSync(app, 0o755)
    expect(await findRaccoon(bin, process.platform, [{ executable: app }])).toEqual({ executable: app })
    expect(await findRaccoon(path.join(root, 'none'), process.platform, [])).toBeNull()
  })
})
