import { describe, expect, it } from 'vitest'
import { createLineDecoder, daemonSchemas } from './daemon-protocol'

describe('createLineDecoder', () => {
  it('keeps a character whole when its bytes arrive in different chunks', () => {
    const lines: string[] = []
    const decode = createLineDecoder((line) => lines.push(line))
    const bytes = Buffer.from('{"text":"中文"}\n{"b":1}\n')
    // Split inside the first character: 中 is three bytes in UTF-8.
    const cut = bytes.indexOf(Buffer.from('中')) + 1
    decode(bytes.subarray(0, cut))
    decode(bytes.subarray(cut))
    expect(lines).toEqual(['{"text":"中文"}', '{"b":1}'])
  })

  it('decodes multi-chunk large lines and multi-line chunks in linear order', () => {
    const lines: string[] = []
    const decode = createLineDecoder((line) => lines.push(line))
    const payload = 'x'.repeat(50_000)
    decode(payload.slice(0, 16_000))
    decode(payload.slice(16_000, 32_000))
    decode(`${payload.slice(32_000)}\nsecond\n\nthird\n`)
    expect(lines).toEqual([payload, 'second', 'third'])
  })

  it('keeps a line that carries a multi-megabyte image whole', () => {
    const lines: string[] = []
    const decode = createLineDecoder((line) => lines.push(line))
    // A 10 MB image in base64 exceeds 1 MiB on its own: no line may be dropped for its length.
    const payload = '{"method":"write","params":{"text":"' + 'A'.repeat(2 * 1024 * 1024) + '"}}'
    for (let at = 0; at < payload.length; at += 64 * 1024) {
      decode(payload.slice(at, at + 64 * 1024))
    }
    decode('\n')
    expect(lines).toEqual([payload])
  })
})

describe('daemon info', () => {
  it('still accepts an older daemon that only names its version and pid', () => {
    expect(daemonSchemas.info.result.parse({ version: '0.23.2', pid: 29976 })).toEqual({ version: '0.23.2', pid: 29976 })
  })

  it('keeps the executable, bundle and inode a newer daemon reports', () => {
    expect(daemonSchemas.info.result.parse({
      version: '0.23.2',
      pid: 1,
      features: ['unset-env'],
      executable: '/Applications/Antumi.app/Contents/MacOS/Antumi',
      bundle: '/Applications/Antumi.app',
      inode: '67814694'
    })).toMatchObject({
      executable: '/Applications/Antumi.app/Contents/MacOS/Antumi',
      bundle: '/Applications/Antumi.app',
      inode: '67814694'
    })
  })
})
