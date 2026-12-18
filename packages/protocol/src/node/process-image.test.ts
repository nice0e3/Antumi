import { statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { processImage } from './process-image'

describe('processImage', () => {
  it('names this process and its inode', async () => {
    const image = await processImage()
    expect(image.executable.length).toBeGreaterThan(0)
    expect(image.inode).toBe(String(statSync(image.executable).ino))
  })

  it('keeps the inode of this process and reads the path again', async () => {
    const first = await processImage()
    const second = await processImage()
    expect(second.inode).toBe(first.inode)
    expect(second.executable.length).toBeGreaterThan(0)
  })
})
