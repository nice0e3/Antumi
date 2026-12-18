import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { CloseBehavior, DEFAULT_CLOSE_BEHAVIOR } from '../shared/close-behavior'

const Preference = z.object({ behavior: CloseBehavior })

export async function readCloseBehavior(file: string): Promise<CloseBehavior> {
  try {
    const parsed = Preference.safeParse(JSON.parse(await readFile(file, 'utf8')))
    return parsed.success ? parsed.data.behavior : DEFAULT_CLOSE_BEHAVIOR
  } catch {
    return DEFAULT_CLOSE_BEHAVIOR
  }
}

export async function writeCloseBehavior(file: string, behavior: CloseBehavior): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  await writeFile(temporary, JSON.stringify({ behavior }, null, 2))
  await rename(temporary, file)
}
