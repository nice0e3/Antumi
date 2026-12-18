import { appendFileSync } from 'node:fs'
import net from 'node:net'

// Recorded before the socket is bound so a reader of the log knows the process ran.
appendFileSync(process.env.STUB_SPAWN_LOG, 'daemon\n')

function reply(socket, id, result) {
  socket.write(`${JSON.stringify({ id, result })}\n`)
}

const server = net.createServer((socket) => {
  let buffer = ''
  socket.on('error', () => {})
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8')
    let end = buffer.indexOf('\n')
    while (end !== -1) {
      const line = buffer.slice(0, end).trim()
      buffer = buffer.slice(end + 1)
      end = buffer.indexOf('\n')
      if (line === '') continue
      let request
      try {
        request = JSON.parse(line)
      } catch {
        continue
      }
      const id = request.id ?? 1
      if (request.method === 'info') reply(socket, id, { version: process.env.STUB_VERSION })
      else if (request.method === 'retire') reply(socket, id, { retired: false, live: 0 })
    }
  })
})

// Core finds the daemon at the socket path it computes, as with the real daemon.
server.listen(process.env.STUB_DAEMON_SOCKET)
