import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { commandExists } from '@antumi/protocol/node'
import { ptyLocaleEnv, startPty } from './pty-session'

const zsh = ['/bin/zsh', '/usr/bin/zsh'].find((candidate) => existsSync(candidate))
const hasLocaleCmd = process.platform !== 'win32' && commandExists('locale', process.cwd(), process.env)

function withoutLocaleEnv<T>(run: () => T): T {
  const saved = Object.entries(process.env).filter(([key]) => key === 'LANG' || key === 'LANGUAGE' || key.startsWith('LC_'))
  try {
    for (const [key] of saved) delete process.env[key]
    return run()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('ptyLocaleEnv', () => {
  it('falls back to a UTF-8 LANG on POSIX when inherited locale is unset, empty, C, or POSIX', () => {
    expect(ptyLocaleEnv({}, {}, undefined, 'darwin')).toEqual({ LANG: 'en_US.UTF-8' })
    expect(ptyLocaleEnv({ LANG: '', LC_CTYPE: '', LC_ALL: '' }, {}, undefined, 'darwin')).toEqual({ LANG: 'en_US.UTF-8' })
    expect(ptyLocaleEnv({ LANG: 'C' }, {}, undefined, 'darwin')).toEqual({ LANG: 'en_US.UTF-8' })
    expect(ptyLocaleEnv({ LANG: 'POSIX' }, {}, undefined, 'darwin')).toEqual({ LANG: 'en_US.UTF-8' })

    expect(ptyLocaleEnv({}, {}, undefined, 'linux')).toEqual({ LANG: 'C.UTF-8' })
    expect(ptyLocaleEnv({ LANG: 'C' }, {}, undefined, 'linux')).toEqual({ LANG: 'C.UTF-8' })
    expect(ptyLocaleEnv({ LANG: 'POSIX' }, {}, undefined, 'linux')).toEqual({ LANG: 'C.UTF-8' })
  })

  it('preserves inherited non-empty POSIX locales even when launch env omits LANG', () => {
    expect(ptyLocaleEnv({ LANG: 'zh_CN.UTF-8' }, { COLORTERM: 'truecolor' }, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({ LANG: 'en_US.utf8' }, {}, undefined, 'linux')).toEqual({})
    expect(ptyLocaleEnv({ LANG: 'C.UTF-8' }, {}, undefined, 'linux')).toEqual({})
    expect(ptyLocaleEnv({ LANG: 'zh_CN.GB18030' }, {}, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({ LC_CTYPE: 'UTF-8' }, {}, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({ LC_CTYPE: 'C', LANG: 'C' }, {}, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({ LC_ALL: 'en_US.UTF-8' }, {}, undefined, 'linux')).toEqual({})
    expect(ptyLocaleEnv({ LC_ALL: 'C', LANG: 'C' }, {}, undefined, 'linux')).toEqual({})
    // POSIX §8.2 treats any non-empty value verbatim rather than trimming whitespace.
    expect(ptyLocaleEnv({ LC_ALL: ' ' }, {}, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({ LANG: ' ' }, {}, undefined, 'darwin')).toEqual({})
  })

  it('lets explicit launch env or unsetEnv for LANG take precedence', () => {
    expect(ptyLocaleEnv({}, { LANG: 'C' }, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({}, { LANG: 'POSIX' }, undefined, 'linux')).toEqual({})
    expect(ptyLocaleEnv({}, { LANG: '' }, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({}, { LANG: 'ja_JP.UTF-8' }, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({ LANG: 'C' }, { LC_ALL: 'C' }, undefined, 'linux')).toEqual({})
    expect(ptyLocaleEnv({ LANG: 'C' }, { LC_CTYPE: 'UTF-8' }, undefined, 'darwin')).toEqual({})
    expect(ptyLocaleEnv({ LC_ALL: 'C' }, { LC_ALL: '' }, undefined, 'darwin')).toEqual({ LANG: 'en_US.UTF-8' })

    expect(ptyLocaleEnv({}, {}, ['LANG'], 'darwin')).toEqual({})
    expect(ptyLocaleEnv({}, { LANG: 'ja_JP.UTF-8' }, ['LANG'], 'darwin')).toEqual({})
    expect(ptyLocaleEnv({}, {}, ['HTTP_PROXY'], 'darwin')).toEqual({ LANG: 'en_US.UTF-8' })
  })

  it('leaves Windows environments untouched', () => {
    expect(ptyLocaleEnv({}, {}, undefined, 'win32')).toEqual({})
    expect(ptyLocaleEnv({ LANG: 'C' }, {}, undefined, 'win32')).toEqual({})
  })
})

describe.skipIf(process.platform === 'win32')('startPty UTF-8 locale integration', () => {
  it.skipIf(!hasLocaleCmd)('activates a UTF-8 charmap in a real PTY when the daemon has no locale', async () => {
    let output = ''
    let settled = false
    let settle: (code: number) => void = () => {}
    const exited = new Promise<number>((resolve) => { settle = resolve })
    const hosted = withoutLocaleEnv(() => startPty(
      { command: 'locale', args: ['charmap'], cwd: process.cwd(), env: {} },
      80,
      24,
      {
        output: (data) => { output += data },
        errorOutput: () => {},
        exit: (code) => {
          settled = true
          settle(code)
        }
      }
    ))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`locale charmap timed out: ${JSON.stringify(output)}`)), 5000)
      })
      const exitCode = await Promise.race([exited, timeout])
      expect(exitCode).toBe(0)
      expect(output.trim()).toBe('UTF-8')
    } finally {
      clearTimeout(timer)
      if (!settled) hosted.kill(true)
    }
  }, 10_000)

  it.skipIf(!zsh)('edits and backspaces multi-byte Chinese input cleanly in zsh without inherited locale', async () => {
    let output = ''
    let settled = false
    let sent = false
    let exiting = false
    let settle: (code: number) => void = () => {}
    const exited = new Promise<number>((resolve) => { settle = resolve })
    const resultLine = /\r?\nRESULT:甲\r?\n/
    const hosted = withoutLocaleEnv(() => startPty(
      { command: zsh!, args: ['-f'], cwd: process.cwd(), env: { PROMPT: 'READY> ', PS1: 'READY> ', RPROMPT: '', RPS1: '' } },
      80,
      24,
      {
        output: (data) => {
          output += data
          if (!sent && output.includes('READY> ')) {
            sent = true
            hosted.write('echo RESULT:甲乙\x7f\r')
          } else if (sent && !exiting && resultLine.test(output)) {
            exiting = true
            hosted.write('exit\r')
          }
        },
        errorOutput: () => {},
        exit: (code) => {
          settled = true
          settle(code)
        }
      }
    ))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`zsh PTY test timed out: ${JSON.stringify(output)}`)), 8000)
      })
      const exitCode = await Promise.race([exited, timeout])
      expect(exitCode).toBe(0)
      expect(output).toMatch(resultLine)
      expect(output).not.toContain('<00')
      expect(output).not.toContain('\uFFFD')
    } finally {
      clearTimeout(timer)
      if (!settled) hosted.kill(true)
    }
  }, 12_000)
})
