import type { IDisposable, Terminal } from '@xterm/xterm'

// Output replayed on attach was answered when it first ran. A query in it answered again (a TUI's
// background colour, a device-attributes probe) reaches the shell as typed text, so until the replay
// is parsed the queries the terminal would answer are read and dropped.
export function quietReplay(term: Pick<Terminal, 'parser' | 'write'>) {
  let quiet = true
  const drop = () => quiet
  const colorQuery = (data: string) => quiet && data.split(';').includes('?')
  const { parser } = term
  const handlers: IDisposable[] = [
    parser.registerCsiHandler({ final: 'c' }, drop),
    parser.registerCsiHandler({ prefix: '>', final: 'c' }, drop),
    parser.registerCsiHandler({ final: 'n' }, drop),
    parser.registerCsiHandler({ prefix: '?', final: 'n' }, drop),
    parser.registerCsiHandler({ intermediates: '$', final: 'p' }, drop),
    parser.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, drop),
    parser.registerCsiHandler({ final: 't' }, drop),
    parser.registerDcsHandler({ intermediates: '$', final: 'q' }, drop),
    ...[4, 10, 11, 12].map((ident) => parser.registerOscHandler(ident, colorQuery))
  ]
  return {
    // Everything written before this was replayed; what comes after is live and answered.
    replayed: () => term.write('', () => { quiet = false }),
    dispose: () => handlers.forEach((handler) => handler.dispose())
  }
}
