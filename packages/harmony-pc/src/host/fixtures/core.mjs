import { appendFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'

const server = http.createServer((_request, response) => {
  response.writeHead(404)
  response.end()
})

server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  // Logged before the endpoint file exists, so once the file is readable this line is too.
  appendFileSync(process.env.STUB_SPAWN_LOG, 'core\n')
  writeFileSync(
    process.env.STUB_CORE_FILE,
    JSON.stringify({
      port: address.port,
      token: 'stub',
      pid: process.pid,
      protocolVersion: Number(process.env.STUB_PROTOCOL_VERSION),
      version: process.env.STUB_VERSION
    })
  )
})
