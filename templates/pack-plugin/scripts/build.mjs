import { readFile, readdir, mkdir, writeFile, cp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
// Only the build uses the SDK, to check the manifest; the package carries no code and needs none.
import { PluginManifest } from '@antumi/plugin-sdk'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = PluginManifest.parse(JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8')))
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
if (pkg.version !== manifest.version) throw new Error('package.json and manifest.json versions must match')
if (manifest.entry) throw new Error('A data pack has no entry; see templates/source-plugin for a plugin with code')

const dist = path.join(root, 'dist')
const artifact = path.join(dist, 'plugin')
await rm(artifact, { recursive: true, force: true })
await mkdir(artifact, { recursive: true })
await cp(path.join(root, 'skills'), path.join(artifact, 'skills'), { recursive: true })
const metadata = JSON.stringify(manifest, null, 2) + '\n'
await writeFile(path.join(artifact, 'manifest.json'), metadata)

const files = { 'manifest.json': strToU8(metadata) }
const walk = async (directory) => {
  for (const entry of await readdir(path.join(artifact, directory), { withFileTypes: true })) {
    const name = `${directory}/${entry.name}`
    if (entry.isDirectory()) await walk(name)
    else files[name] = new Uint8Array(await readFile(path.join(artifact, name)))
  }
}
await walk('skills')
// A logo file the manifest names goes into the package beside it, at the same path.
const iconFile = manifest.icon && 'file' in manifest.icon ? manifest.icon.file : null
const iconBytes = iconFile ? new Uint8Array(await readFile(path.join(root, iconFile))) : null
if (iconFile && iconBytes) {
  await mkdir(path.dirname(path.join(artifact, iconFile)), { recursive: true })
  await writeFile(path.join(artifact, iconFile), iconBytes)
}
if (iconFile && iconBytes) files[iconFile] = iconBytes
const name = `${pkg.name}-${pkg.version}.zip`
await writeFile(path.join(dist, name), zipSync(files))
process.stdout.write(`Built dist/${name}\n`)
