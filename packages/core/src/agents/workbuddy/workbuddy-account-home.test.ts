import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareWorkbuddyHome } from './workbuddy-account-home'

// A WorkBuddy account keeps its sessions in the WorkBuddy app's own folder for its site (~/.workbuddy for the China build,
// ~/.workbuddy-ai for WorkBuddy AI), so a session the app made continues here and one made here shows in the app. Its skills and
// the rest stay shared with CodeBuddy's folder as before; its plugins are WorkBuddy's own store's (workbuddy-plugins.ts).
const dirs: string[] = []
afterEach(() => { dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })) })

const setup = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'wb-home-'))
  dirs.push(root)
  const homes = { china: path.join(root, '.workbuddy'), international: path.join(root, '.workbuddy-ai') }
  const codebuddy = path.join(root, '.codebuddy')
  mkdirSync(path.join(codebuddy, 'projects', 'p'), { recursive: true })
  mkdirSync(path.join(codebuddy, 'skills'), { recursive: true })
  return { root, homes, codebuddy, account: path.join(root, 'accounts', 'a1') }
}

describe('a WorkBuddy account’s folder', () => {
  it('keeps its sessions in the app’s folder for its site, making it where the app is not installed', async () => {
    const { homes, codebuddy, account } = setup()
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy })
    expect(readlinkSync(path.join(account, 'projects'))).toBe(path.join(homes.china, 'projects'))
    expect(existsSync(path.join(homes.china, 'projects'))).toBe(true)
    // Skills stay CodeBuddy's, shared as before.
    expect(readlinkSync(path.join(account, 'skills'))).toBe(path.join(codebuddy, 'skills'))
    const intl = path.join(path.dirname(account), 'a2')
    await prepareWorkbuddyHome(intl, 'international', { homes, codebuddy })
    expect(readlinkSync(path.join(intl, 'projects'))).toBe(path.join(homes.international, 'projects'))
  })

  it('moves an account off CodeBuddy’s sessions folder, carrying the sessions it ran there over, and leaving CodeBuddy’s own', async () => {
    const { homes, codebuddy, account } = setup()
    mkdirSync(account, { recursive: true })
    symlinkSync(path.join(codebuddy, 'projects'), path.join(account, 'projects'))
    // A session this account ran (its file named by the id the stage kept), and one of CodeBuddy's own.
    writeFileSync(path.join(codebuddy, 'projects', 'p', 'mine.jsonl'), 'session of the account\n')
    writeFileSync(path.join(codebuddy, 'projects', 'p', 'theirs.jsonl'), 'codebuddy session\n')
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy, ownSessions: ['mine'] })
    expect(readlinkSync(path.join(account, 'projects'))).toBe(path.join(homes.china, 'projects'))
    expect(readFileSync(path.join(homes.china, 'projects', 'p', 'mine.jsonl'), 'utf8')).toBe('session of the account\n')
    // Copied, not moved: CodeBuddy's folder keeps what it had.
    expect(existsSync(path.join(codebuddy, 'projects', 'p', 'mine.jsonl'))).toBe(true)
    expect(existsSync(path.join(homes.china, 'projects', 'p', 'theirs.jsonl'))).toBe(false)
  })

  it('never overwrites a session the app already has, and leaves an account already on the app’s folder as it is', async () => {
    const { homes, codebuddy, account } = setup()
    mkdirSync(path.join(homes.china, 'projects', 'p'), { recursive: true })
    writeFileSync(path.join(homes.china, 'projects', 'p', 'mine.jsonl'), 'the app’s copy\n')
    mkdirSync(account, { recursive: true })
    symlinkSync(path.join(codebuddy, 'projects'), path.join(account, 'projects'))
    writeFileSync(path.join(codebuddy, 'projects', 'p', 'mine.jsonl'), 'older copy\n')
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy, ownSessions: ['mine'] })
    expect(readFileSync(path.join(homes.china, 'projects', 'p', 'mine.jsonl'), 'utf8')).toBe('the app’s copy\n')
    // Again: the link is left as it is, not removed and made again (a moment with none, or none at all where it cannot be made).
    const before = lstatSync(path.join(account, 'projects')).ino
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy, ownSessions: ['mine'] })
    expect(lstatSync(path.join(account, 'projects')).isSymbolicLink()).toBe(true)
    expect(lstatSync(path.join(account, 'projects')).ino).toBe(before)
    expect(readlinkSync(path.join(account, 'projects'))).toBe(path.join(homes.china, 'projects'))
  })

  it('takes only ids that are file names: a dot, two dots or a name with a slash are not', async () => {
    const { homes, codebuddy, account } = setup()
    mkdirSync(account, { recursive: true })
    symlinkSync(path.join(codebuddy, 'projects'), path.join(account, 'projects'))
    // Files whose names are those ids would be taken were the ids not checked.
    writeFileSync(path.join(codebuddy, 'projects', 'p', '...jsonl'), 'dot\n')
    writeFileSync(path.join(codebuddy, 'projects', 'p', '.hidden.jsonl'), 'hidden\n')
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy, ownSessions: ['..', '.hidden', 'a/b'] })
    expect(existsSync(path.join(homes.china, 'projects', 'p'))).toBe(false)
  })

  it('does not take sessions again once an account is on the app’s folder, though some were left behind', async () => {
    const { homes, codebuddy, account } = setup()
    mkdirSync(account, { recursive: true })
    symlinkSync(path.join(homes.china, 'projects'), path.join(account, 'projects'))
    mkdirSync(path.join(homes.china, 'projects'), { recursive: true })
    writeFileSync(path.join(codebuddy, 'projects', 'p', 'mine.jsonl'), 'still in codebuddy\n')
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy, ownSessions: ['mine'] })
    expect(existsSync(path.join(homes.china, 'projects', 'p', 'mine.jsonl'))).toBe(false)
  })

  it('does not link a new account’s sessions folder to CodeBuddy’s, even for a moment, so none of CodeBuddy’s sessions are taken', async () => {
    const { homes, codebuddy, account } = setup()
    // A CodeBuddy session whose id the account would take, were it ever pointed at CodeBuddy's folder.
    writeFileSync(path.join(codebuddy, 'projects', 'p', 'shared-id.jsonl'), 'codebuddy\n')
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy, ownSessions: ['shared-id'] })
    expect(existsSync(path.join(homes.china, 'projects', 'p', 'shared-id.jsonl'))).toBe(false)
    expect(readlinkSync(path.join(account, 'projects'))).not.toBe(path.join(codebuddy, 'projects'))
    expect(readlinkSync(path.join(account, 'projects'))).toBe(path.join(homes.china, 'projects'))
  })

  it('takes a session id only as a file name, never a path', async () => {
    const { homes, codebuddy, account } = setup()
    mkdirSync(account, { recursive: true })
    symlinkSync(path.join(codebuddy, 'projects'), path.join(account, 'projects'))
    writeFileSync(path.join(codebuddy, 'secret.jsonl'), 'outside\n')
    await prepareWorkbuddyHome(account, 'china', { homes, codebuddy, ownSessions: ['../secret', '..', ''] })
    expect(existsSync(path.join(homes.china, 'secret.jsonl'))).toBe(false)
    expect(existsSync(path.join(homes.china, 'projects', 'secret.jsonl'))).toBe(false)
  })
})
