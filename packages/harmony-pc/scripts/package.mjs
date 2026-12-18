// Builds the desktop renderer, bundles the backend for OHOS, and lays both into the HAP's
// rawfile so the ArkTS shell can unpack and run them.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(pkg, '../..')
const out = path.join(pkg, 'out')
const renderer = path.join(repo, 'packages/desktop/out/renderer')
const rawfile = path.join(pkg, 'entry/src/main/resources/rawfile')

// The pinned pnpm cannot download its own OpenHarmony binary on a HarmonyOS device, so
// harmonybrew's copy runs there; anywhere else any pnpm on PATH (or ANTUMI_PNPM) does.
// The preload adds --pm-on-fail=ignore to nested pnpm calls the desktop build makes.
const harmonybrewPnpm = path.join(homedir(), '.harmonybrew/lib/node_modules/pnpm/bin/pnpm.cjs')
const pnpmEntry = process.env.ANTUMI_PNPM ?? (existsSync(harmonybrewPnpm) ? harmonybrewPnpm : '')
if (pnpmEntry !== '' && !existsSync(pnpmEntry)) {
  throw new Error(`[package] pnpm not found at ${pnpmEntry} — unset ANTUMI_PNPM or point it at a pnpm entry`)
}
const pmIgnore = path.join(pkg, 'scripts/pnpm-version-switch-ignore.cjs')
const nodeOptions = [process.env.NODE_OPTIONS, `--require=${pmIgnore}`].filter(Boolean).join(' ')

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) walk(file, files)
    else files.push(file)
  }
  return files
}

function report(label, dir) {
  const files = walk(dir)
  const bytes = files.reduce((sum, file) => sum + statSync(file).size, 0)
  console.log(`[package] ${label}: ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MiB`)
}

console.log('[package] building the desktop renderer')
const pnpmArgs = ['--pm-on-fail=ignore', '--filter', '@antumi/desktop', 'run', 'build']
const pnpmEnv = { ...process.env, NODE_OPTIONS: nodeOptions }
if (pnpmEntry !== '') {
  execFileSync(process.execPath, [pnpmEntry, ...pnpmArgs], { cwd: repo, stdio: 'inherit', env: pnpmEnv })
} else {
  execFileSync('pnpm', pnpmArgs, { cwd: repo, stdio: 'inherit', env: pnpmEnv })
}
if (!existsSync(path.join(renderer, 'index.html'))) throw new Error(`[package] no renderer at ${renderer}`)

const web = path.join(out, 'web')
rmSync(web, { recursive: true, force: true })
cpSync(renderer, web, { recursive: true })
report('web', web)

console.log('[package] bundling the backend for OHOS')
await import('./bundle-backend-ohos.mjs')
report('backend', path.join(out, 'backend'))

console.log('[package] packing the remote backend')
await import('./pack-remote-backend.mjs')
if (existsSync(path.join(out, 'linux-backend'))) report('linux-backend', path.join(out, 'linux-backend'))

// Both trees are staged beside their targets first and then swapped by rename, so a failure
// during the copy leaves the old pair untouched instead of a half-replaced mixture.
mkdirSync(rawfile, { recursive: true })
const staged = []
for (const name of ['web', 'backend', 'linux-backend']) {
  if (!existsSync(path.join(out, name))) continue
  const staging = path.join(rawfile, `.staging-${name}`)
  rmSync(staging, { recursive: true, force: true })
  cpSync(path.join(out, name), staging, { recursive: true })
  staged.push({ name, staging })
}
for (const { name, staging } of staged) {
  const target = path.join(rawfile, name)
  rmSync(target, { recursive: true, force: true })
  renameSync(staging, target)
}
// A build that carries no archives must not keep shipping an earlier one's.
if (!staged.some(({ name }) => name === 'linux-backend')) {
  rmSync(path.join(rawfile, 'linux-backend'), { recursive: true, force: true })
}
// The HAP's versionName is display-only; the runtime version is the repo package version.
const version = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).version
writeFileSync(path.join(rawfile, 'runtime-version'), `${version}\n`)
cpSync(path.join(pkg, 'scripts/antumi-host.sh'), path.join(rawfile, 'antumi-host'))
report('rawfile', rawfile)
