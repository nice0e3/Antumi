import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useWords } from '../entry/src/main/ets/model/words'

// The app's string resources for the Node tests, filled as the phone's resource manager fills them:
// %s and %d in order, %1$s by position, %% as a percent sign. A missing name fails loudly.
// The module's strings and the app's own (AppScope), which the build merges into one table.
const here = path.dirname(fileURLToPath(import.meta.url))
const files = ['../AppScope/resources/base/element/string.json', '../entry/src/main/resources/base/element/string.json']
export const STRINGS = new Map(files.flatMap((file) => {
  const parsed: { string: Array<{ name: string; value: string }> } = JSON.parse(readFileSync(path.join(here, file), 'utf8'))
  return parsed.string.map((entry): [string, string] => [entry.name, entry.value])
}))

export function fill(value: string, args: Array<string | number>): string {
  let next = 0
  return value.replace(/%(%|(\d+)\$[sdf]|[sdf])/g, (_match, spec: string, position: string | undefined) => {
    if (spec === '%') return '%'
    const index = position !== undefined ? Number(position) - 1 : next++
    const arg = args[index]
    if (arg === undefined) throw new Error(`missing argument ${index + 1} for "${value}"`)
    return String(arg)
  })
}

export function useResourceWords(): void {
  useWords((name, args) => {
    const value = STRINGS.get(name)
    return value === undefined ? null : fill(value, args)
  })
}
