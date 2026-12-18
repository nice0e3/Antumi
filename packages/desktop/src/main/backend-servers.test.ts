import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readSavedServers, writeSavedServers } from './backend-servers'

const dirs: string[] = []

async function file(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'antumi-servers-'))
  dirs.push(dir)
  return join(dir, 'backend-servers.json')
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('saved servers', () => {
  it('reads none where the file is missing or unreadable', async () => {
    expect(await readSavedServers(await file())).toEqual([])
    const path = await file()
    await writeFile(path, '{not json')
    expect(await readSavedServers(path)).toEqual([])
  })

  it('keeps the destination and its shared-storage consent', async () => {
    const path = await file()
    const servers = [{ host: 'dev@box', allowSharedStorage: true }, { host: 'work-alias' }]
    await writeSavedServers(path, servers)
    expect(await readSavedServers(path)).toEqual(servers)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(servers)
  })

  it('keeps the name the user gave a server', async () => {
    const path = await file()
    const servers = [{ host: 'dev@box', name: '生产机', allowSharedStorage: true }, { host: 'other@box' }]
    await writeSavedServers(path, servers)
    expect(await readSavedServers(path)).toEqual(servers)
  })

  it('drops entries ssh cannot take', async () => {
    const path = await file()
    await writeFile(path, JSON.stringify([{ host: 'ok' }, { host: 'ok', allowSharedStorage: true }, { host: '-option' }, { host: 'two words' }]))
    expect(await readSavedServers(path)).toEqual([{ host: 'ok' }])
  })
})
