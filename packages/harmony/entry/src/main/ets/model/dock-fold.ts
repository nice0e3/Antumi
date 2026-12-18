// Whether the request card above the composer folds to one line, as the Android app's dock-fold.ts.
// Nobody answers a request they were not shown, so with the keyboard up the card folds once the room
// it is given cannot show what it asks, whatever took the room: the keyboard, a long draft, a small
// screen or large text.

// Less window than this (vp) left above the keyboard holds no card beside the composer.
const FOLD_ROOM = 420
// A question's scrolling body shows its kicker, the question and a first answer in this much (at
// the default text size); less, and it folds. An approval is held to more: see DockRoom.whole.
export const BODY_ROOM = 104

export interface DockRoom {
  // Height the keyboard covers (vp); 0 while it is away or floats.
  keyboard: number
  window: number
  fontScale: number
  // In a field of the card's own, which must stay in view instead.
  typing: boolean
  // The card asks to allow something: it shows all its body holds, or folds. A command cut off
  // above the button that allows it is the one thing this card must never show.
  whole: boolean
  // The body's laid-out height and the height its content wants; null until measured.
  body: number | null
  content: number | null
  // What was decided last: folded for lack of room stays so until the keyboard goes, as the room
  // comes back once folded and would otherwise flip it open and shut.
  folded: boolean
}

// So little window left above a docked keyboard that nothing beside the composer fits, measured or not.
export function windowCrowded(keyboard: number, window: number): boolean {
  return keyboard > 0 && window - keyboard < FOLD_ROOM
}

export function dockFolded(room: DockRoom): boolean {
  if (room.keyboard <= 0 || room.typing) return false
  if (room.folded || windowCrowded(room.keyboard, room.window)) return true
  if (room.body === null || room.content === null) return false
  // A point of slack for rounding, so content that fits exactly does not fold.
  return room.body + 1 < (room.whole ? room.content : Math.min(room.content, BODY_ROOM * room.fontScale))
}
