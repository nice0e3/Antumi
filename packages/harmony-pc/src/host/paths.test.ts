import { describe, expect, it } from 'vitest'
// The ~/.antumi layout, spelled once for every file that builds or reads it.
import {
  ANTUMI_DIR_NAME,
  LAUNCHER_NAME,
  antumiDir,
  hostFilePath,
  launcherPath,
  runtimeDir,
  versionsDir
} from '../../entry/src/main/ets/host/Paths'

const HOME = '/home/dev'

describe('Paths', () => {
  it('spells the ~/.antumi layout consistently', () => {
    expect(antumiDir(HOME)).toBe(`${HOME}/.antumi`)
    expect(launcherPath(HOME)).toBe(`${HOME}/.antumi/bin/antumi-host`)
    expect(hostFilePath(HOME)).toBe(`${HOME}/.antumi/host.json`)
    expect(runtimeDir(HOME)).toBe(`${HOME}/.antumi/runtime`)
    expect(versionsDir(HOME)).toBe(`${HOME}/.antumi/runtime/versions`)
  })

  it('names the dir and launcher the export, the block and the lock agree on', () => {
    expect(ANTUMI_DIR_NAME).toBe('.antumi')
    expect(LAUNCHER_NAME).toBe('antumi-host')
  })
})
