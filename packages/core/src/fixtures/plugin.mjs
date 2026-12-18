import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url)))
const behavior = JSON.parse(readFileSync(new URL('./behavior.json', import.meta.url)))
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
let loginId
let answers = []
let onHostResult
function runHostCalls(id, method) {
  if (!behavior.hostCalls) return false
  const calls = behavior.hostCalls
  const results = []
  let next = 0
  const sendNext = () => { send({ type: 'host', id: `h${next}`, ...calls[next] }); next += 1 }
  onHostResult = (answer) => {
    results.push(answer)
    if (results.length === calls.length) send({ type: 'result', id, result: method === 'page' ? { result: results } : method === 'normalizeKey' ? JSON.stringify(results) : method === 'view' ? { title: JSON.stringify(results).slice(0, 120), children: [] } : method === 'mention' ? { items: [{ id: 'host', title: JSON.stringify(results).slice(0, 120) }] } : method === 'context' ? { text: JSON.stringify(results) } : {} })
    else if (!behavior.hostAtOnce) sendNext()
  }
  if (behavior.hostAtOnce) calls.forEach(sendNext)
  else sendNext()
  return true
}
function answerEvent(id, method) {
  if (behavior.eventError) send({ type: 'error', id, error: { code: 'request-failed', message: behavior.eventError } })
  else if (!runHostCalls(id, method)) send({ type: 'result', id, result: {} })
}
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'hostResult') { onHostResult?.(message); return }
  if (message.type === 'answer') {
    answers.push(message.value)
    if (answers.length === 1) send({ type: 'prompt', id: 'second', prompt: { kind: 'secret', label: String(process.pid) } })
    else send({ type: 'result', id: loginId, result: { credential: { kind: 'token', payload: { token: answers.join(':') } }, account: 'Demo' } })
    return
  }
  const { id, method, params } = message
  if (method === 'handshake') {
    send({ type: 'result', id, result: { protocolVersion: behavior.badHandshake ? 999 : 1, id: manifest.id, version: manifest.version, sources: (manifest.contributes.sources ?? []).map((source) => source.id), ...(behavior.legacyHandshake ? {} : { pages: behavior.badPages ? ['wrong'] : (manifest.contributes.pages ?? []).map((page) => page.id) }), ...(behavior.features ? { features: behavior.features } : {}), ...(behavior.handledEvents ? { events: behavior.handledEvents } : {}) } })
    return
  }
  if (behavior.stderr) process.stderr.write(behavior.stderr)
  if (behavior.mode === 'crash') process.exit(2)
  if (behavior.mode === 'hang') return
  if (behavior.mode === 'invalid') { process.stdout.write('not JSON\n'); return }
  if (behavior.mode === 'oversize') { process.stdout.write('x'.repeat(9 * 1024 * 1024)); return }
  if (behavior.mode === 'callback') { send({ type: 'prompt', id: 'unauthorized', prompt: { kind: 'secret', label: 'Token' } }); return }
  // event and schedule calls are logged to calls.log, then answered after eventDelay ms, or fail with eventError.
  if (method === 'command') {
    appendFileSync(new URL('./calls.log', import.meta.url), `${JSON.stringify({ method, params, pid: process.pid, at: Date.now() })}\n`)
    const reply = () => behavior.commandError ? send({ type: 'error', id, error: { code: 'request-failed', message: behavior.commandError } }) : runHostCalls(id, method) || send({ type: 'result', id, result: behavior.commandResult ?? {} })
    if (behavior.commandDelay) setTimeout(reply, behavior.commandDelay)
    else reply()
    return
  }
  // view calls are logged too, then answered with behavior.view after viewDelay ms (or its host calls' answers as the title).
  if (method === 'view') {
    appendFileSync(new URL('./calls.log', import.meta.url), `${JSON.stringify({ method, params, pid: process.pid, at: Date.now() })}\n`)
    const reply = () => runHostCalls(id, method) || send({ type: 'result', id, result: behavior.view ?? { children: [] } })
    if (behavior.viewDelay) setTimeout(reply, behavior.viewDelay)
    else reply()
    return
  }
  // mention and context calls are logged too, then answered after replyDelay ms with behavior.mention
  // or behavior.context (or what host calls answered), or fail with replyError.
  if (method === 'mention' || method === 'context') {
    appendFileSync(new URL('./calls.log', import.meta.url), `${JSON.stringify({ method, params, pid: process.pid, at: Date.now() })}\n`)
    const answer = method === 'context' ? (behavior.context === undefined ? { title: 'ABC-1', text: 'The item says hello.' } : behavior.context)
      : params.action === 'search' ? behavior.mention ?? { items: [{ id: 'abc-1', title: `Found ${params.query}` }] } : behavior.resolved ?? { title: 'ABC-1', text: `Text of ${params.item}`, url: 'https://tracker.test/ABC-1' }
    const reply = () => behavior.replyError ? send({ type: 'error', id, error: { code: 'request-failed', message: behavior.replyError } }) : runHostCalls(id, method) || send({ type: 'result', id, result: answer })
    if (behavior.replyDelay) setTimeout(reply, behavior.replyDelay)
    else reply()
    return
  }
  if (method === 'event' || method === 'schedule') {
    appendFileSync(new URL('./calls.log', import.meta.url), `${JSON.stringify({ method, params, pid: process.pid, at: Date.now() })}\n`)
    if (behavior.eventDelay) { setTimeout(() => answerEvent(id, method), behavior.eventDelay); return }
    answerEvent(id, method)
    return
  }
  if (runHostCalls(id, method)) return
  if (method === 'login') {
    loginId = id
    send({ type: 'notify', notice: { message: 'Signing in' } })
    send({ type: 'prompt', id: 'first', prompt: { kind: 'secret', label: String(process.pid) } })
    return
  }
  if (method === 'page') {
    const reply = () => send(behavior.pageError ? { type: 'error', id, error: { code: 'request-failed', message: behavior.pageError } } : { type: 'result', id, result: { result: behavior.echoContext ? params.context ?? null : params.params } })
    if (behavior.delay) setTimeout(reply, behavior.delay)
    else reply()
    return
  }
  const result = method === 'envCredential' ? null
    : method === 'normalizeSettings' ? behavior.changeSettings ? { query: 'changed' } : params.settings
    : method === 'normalizeKey' ? behavior.mode === 'environment' ? JSON.stringify(process.env) : params.key.trim()
    : method === 'list' ? []
    : { key: params.key, title: 'Demo', url: 'https://example.test/1', status: 'open', statusCategory: 'todo', type: 'Issue', priority: null, updatedAt: null, markdown: 'Snapshot', ...(params.images === false ? { imagesDeferred: 1 } : {}) }
  send({ type: 'result', id, result })
})
