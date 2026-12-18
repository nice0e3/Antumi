// A page of chat stages (oldest first, the oldest at stage index `first`) cut to its newest `limit`
// items. Whole stages dropped come back on the next page back, which starts before `first`; only
// a stage cut short loses its start, and the page says so. keep: what a stage cut short holds on
// to all the same, in place, beyond the limit; its state item, which comes first in the stage and
// says what it offers (modes, models, the queue), and without which a client shows no options.
// resume: the stage cut short's oldest item kept, where paging through that stage goes on.
export function limitChatPage<T>(pages: readonly (readonly T[])[], first: number, limit: number, keep: (item: T) => boolean = () => false): { items: T[]; first: number; truncated: boolean; resume?: T } {
  const kept = pages.map((page) => [...page])
  let drop = kept.reduce((sum, page) => sum + page.length, 0) - limit
  let index = first
  while (drop > 0 && kept.length > 0 && drop >= kept[0]!.length) {
    drop -= kept.shift()!.length
    index++
  }
  if (drop > 0 && kept.length > 0) {
    const stage = kept[0]!
    kept[0] = [...stage.slice(0, drop).filter(keep), ...stage.slice(drop)]
    return { items: kept.flat(), first: index, truncated: true, resume: stage[drop]! }
  }
  return { items: kept.flat(), first: index, truncated: false }
}
