import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { isIP } from 'node:net'
import { decryptFile } from '@wecom/aibot-node-sdk'
import { MAX_ATTACHMENT_BYTES } from '@antumi/protocol'
import { publicNetworkAddress } from './public-network-address'

export async function fetchWecomPicture(rawUrl: string, key: string, stop: AbortSignal): Promise<Buffer> {
  const url = new URL(rawUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(url.hostname.replace(/^\[|\]$/g, ''))) throw new Error('invalid image address')
  if (Buffer.from(key, 'base64').length !== 32) throw new Error('invalid image key')
  const signal = AbortSignal.any([stop, AbortSignal.timeout(25_000)])
  const address = await new Promise<Awaited<ReturnType<typeof lookupAll>>[number]>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    void lookupAll(url.hostname).then((addresses) => {
      const allowed = addresses.find(({ address }) => publicNetworkAddress(address))
      if (!allowed) throw new Error('image address is not public')
      resolve(allowed)
    }).catch(reject).finally(() => signal.removeEventListener('abort', abort))
  })
  const limit = MAX_ATTACHMENT_BYTES + 32
  const encrypted = await new Promise<Buffer>((resolve, reject) => {
    // Connect to the address we checked, while TLS still authenticates the URL hostname.
    const request = get(url, { agent: false, signal, family: address.family, lookup: (_host, _options, done) => done(null, address.address, address.family) }, (response) => {
      if (response.statusCode !== 200 || Number(response.headers['content-length']) > limit) {
        response.destroy()
        reject(new Error('image unavailable'))
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      response.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > limit) response.destroy(new Error('image too large'))
        else chunks.push(chunk)
      })
      response.on('end', () => resolve(Buffer.concat(chunks, bytes)))
      response.on('error', reject)
    })
    request.on('error', reject)
  })
  const decoded = decryptFile(encrypted, key)
  if (!decoded.length || decoded.length > MAX_ATTACHMENT_BYTES) throw new Error('invalid image size')
  return decoded
}

function lookupAll(hostname: string) {
  return lookup(hostname, { all: true })
}
