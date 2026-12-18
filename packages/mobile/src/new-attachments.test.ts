import { describe, expect, it } from 'vitest'
import { MAX_IMAGE_NAME_LENGTH } from '@antumi/protocol'
import { NEW_IMAGE_LIMIT, carriedAttachments, filesOffered, taskImageRefs, type NewImage, type PickedFile } from './new-attachments'

const image = (id: string, name = `${id}.png`): NewImage => ({ id, width: 10, height: 10, name })
const file: PickedFile = { uri: 'file:///cache/notes.txt', name: 'notes.txt', size: 12 }

describe('new sheet attachments', () => {
  it('carries pictures and files to a new conversation where the computer takes files', () => {
    expect(carriedAttachments('conversation', true, [image('a')], [file])).toEqual({ images: [image('a')], files: [file] })
    expect(filesOffered('conversation', true)).toBe(true)
  })

  it('offers no files where the computer does not take them', () => {
    expect(filesOffered('conversation', false)).toBe(false)
    expect(carriedAttachments('conversation', false, [image('a')], [file]).files).toEqual([])
  })

  it('carries only pictures to a task, keeping files for the conversation side', () => {
    expect(filesOffered('task', true)).toBe(false)
    expect(carriedAttachments('task', true, [image('a')], [file])).toEqual({ images: [image('a')], files: [] })
  })

  it('never carries more pictures than either side takes', () => {
    const many = Array.from({ length: NEW_IMAGE_LIMIT + 2 }, (_, index) => image(String(index)))
    expect(carriedAttachments('task', true, many, []).images).toHaveLength(NEW_IMAGE_LIMIT)
    expect(carriedAttachments('conversation', true, many, []).images).toHaveLength(NEW_IMAGE_LIMIT)
  })

  it('names a task’s pictures within the task’s limit', () => {
    expect(taskImageRefs([image('a', '  shot.png ')])).toEqual([{ id: 'a', name: 'shot.png' }])
    expect(taskImageRefs([image('b', 'x'.repeat(300))])[0]!.name).toHaveLength(MAX_IMAGE_NAME_LENGTH)
  })
})
