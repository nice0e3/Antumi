// Copies the Linux backend archives the app installs on a server (docs/REMOTE.md) into the HAP:
// pack-linux-backend's output from packages/desktop/build/linux-backend, one per architecture,
// laid at out/linux-backend for package.mjs to stage into the rawfile. A machine that holds no
// archives packs a HAP that runs its backend on this machine only; a stale one fails the pack.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(pkg, '../..')
const source = path.join(repo, 'packages/desktop/build/linux-backend')
const out = path.join(pkg, 'out/linux-backend')

rmSync(out, { recursive: true, force: true })

const version = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version
let packed = 0
for (const arch of ['x64', 'arm64']) {
  const manifestFile = path.join(source, `backend-linux-${arch}.json`)
  if (!existsSync(manifestFile)) continue
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  if (typeof manifest.file !== 'string' || typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256)) {
    throw new Error(`[pack-remote-backend] ${manifestFile} is not a manifest pack-linux-backend wrote`)
  }
  if (manifest.version !== undefined && manifest.version !== version) {
    throw new Error(`[pack-remote-backend] ${manifestFile} was packed at ${manifest.version} but the repo is ${version}; rebuild it on Linux or delete it`)
  }
  const archive = path.join(source, manifest.file)
  const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
  if (sha256 !== manifest.sha256) throw new Error(`[pack-remote-backend] ${archive} does not match the sha256 in its manifest`)
  if (packed === 0) mkdirSync(out, { recursive: true })
  copyFileSync(archive, path.join(out, manifest.file))
  copyFileSync(manifestFile, path.join(out, `backend-linux-${arch}.json`))
  console.log(`[pack-remote-backend] ${arch}: ${manifest.file} ${(readFileSync(archive).length / 1024 / 1024).toFixed(1)}MB`)
  packed += 1
}
if (packed === 0) console.log('[pack-remote-backend] no Linux backend archives: the HAP runs its backend on this machine only')
