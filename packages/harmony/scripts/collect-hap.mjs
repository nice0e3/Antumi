// Copies the unsigned HAP hvigor made into dist/ under the name a GitHub release carries:
// Antumi-<version>-harmony-unsigned.hap (docs/RELEASING.md, 鸿蒙手机端). Unsigned on purpose: a
// HarmonyOS phone installs only what is signed for it, so each user signs it with their own
// Huawei account.
import { copyFileSync, createReadStream, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
// app.json5 is JSON with comments allowed; this one has none.
const version = JSON.parse(readFileSync(path.join(root, 'AppScope/app.json5'), 'utf8')).app.versionName
const built = path.join(root, 'entry/build/default/outputs/default/entry-default-unsigned.hap')
const dist = path.join(root, 'dist')

try {
  statSync(built)
} catch {
  throw new Error(`No ${path.relative(root, built)}: run hvigor's assembleHap in packages/harmony first.`)
}

// A release carries no one's AppGallery Connect registration: refuse a build that took
// agc.local.json's bundle name or client ID. This module.json is the one packed into the HAP.
const packaged = JSON.parse(readFileSync(path.join(root, 'entry/build/default/intermediates/package/default/module.json'), 'utf8'))
const declared = JSON.parse(readFileSync(path.join(root, 'AppScope/app.json5'), 'utf8')).app.bundleName
if (packaged.app.bundleName !== declared || (packaged.module.metadata ?? []).some((each) => each.name === 'client_id')) {
  throw new Error(`This build carries agc.local.json's registration (bundle ${packaged.app.bundleName}): build again without that file for a release.`)
}

mkdirSync(dist, { recursive: true })
for (const name of readdirSync(dist)) if (/^Antumi-.+-harmony.*\.hap$|^SHA256SUMS-harmony$/.test(name)) rmSync(path.join(dist, name))
const name = `Antumi-${version}-harmony-unsigned.hap`
const target = path.join(dist, name)
copyFileSync(built, target)

const hash = createHash('sha256')
for await (const chunk of createReadStream(target)) hash.update(chunk)
writeFileSync(path.join(dist, 'SHA256SUMS-harmony'), `${hash.digest('hex')}  ${name}\n`)
console.log(`${path.relative(root, target)}  ${(statSync(target).size / 1048576).toFixed(1)} MB`)
