// The app's words come from its string resources (resources/base/element/string.json), so another
// language is another resource folder. On the phone they are read through the resource manager,
// in the Node tests from the same file; either fills %s, %d and %1$s in order.

export type Words = (name: string, args: Array<string | number>) => string | null

let current: Words = (name: string): string | null => null

export function useWords(words: Words): void {
  current = words
}

// A word by its resource name; the name itself when there is none, which a test catches.
export function say(name: string, ...args: Array<string | number>): string {
  return current(name, args) ?? name
}

// A word that may not exist, as an agent's name for a mode a newer core added.
export function sayIfKnown(name: string): string | null {
  return current(name, [])
}

// A resource name from an id that may hold other characters.
export function resourceKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, '_')
}
