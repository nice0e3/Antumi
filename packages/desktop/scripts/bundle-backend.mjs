// Bundles daemon, core, Antumi's MCP server and the phone and channel gateways into out/backend for a packaged app: one ESM file
// each, run by Electron's binary as plain Node (ELECTRON_RUN_AS_NODE), so users need no Node
// install. node-pty stays external: its prebuilt binding is copied beside the bundles.
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { BACKEND_ENTRIES } from './backend-entries.mjs'
import { assertLinuxBindingCompatible } from './linux-binding-compatibility.mjs'

const desktop = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const repo = path.resolve(desktop, '../..')
const out = path.join(desktop, 'out', 'backend')
await import('../../../scripts/build-plugins.mjs')

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
mkdirSync(path.join(out, 'plugins/dsh'), { recursive: true })
cpSync(path.join(repo, 'packages/dsh-runtime/dist/runtime.tgz'), path.join(out, 'plugins/dsh/runtime.tgz'))

// Some bundled CJS dependencies call require() at runtime; give the ESM output one.
const banner = `import { createRequire as __antumiRequire } from 'node:module';\nconst require = __antumiRequire(import.meta.url);\n`

// With --linux-backend, the two programs only a backend on another Linux machine has, which the app
// runs there (docs/WSL.md, docs/REMOTE.md): the tunnel helper, and what tells it which of daemon
// and core to start. No app's own backend carries them.
const forLinuxBackend = process.argv.includes('--linux-backend')
  ? [['backend-tunnel', 'packages/core/src/backend-tunnel-main.ts'], ['backend-control', 'packages/core/src/backend-control-main.ts']]
  : []

for (const [name, entry] of [...BACKEND_ENTRIES, ...forLinuxBackend]) {
  await build({
    entryPoints: [path.join(repo, entry)],
    outfile: path.join(out, `${name}.mjs`),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['node-pty'],
    banner: { js: banner },
    logLevel: 'warning'
  })
}

// The bridge, which runs on the user's own server rather than here: bridge-install.ts carries it
// there inside a script, for whatever Node that server has, from 14 on.
await build({
  entryPoints: [path.join(repo, 'packages/core/src/bridge-server-main.ts')],
  outfile: path.join(out, 'bridge-server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node14',
  minify: true,
  banner: { js: banner },
  logLevel: 'warning'
})

// The prebuilt binding next to the bundles, where `import 'node-pty'` resolves it. Only the target
// platform's prebuilds (--platform, this machine's by default): the rest is 50MB of others. Debug
// symbols stay behind too. node-pty ships no Linux prebuild, so there install compiled one into
// build/Release: only the binding is taken, so Linux builds on Linux, for this machine's arch.
const platformFlag = process.argv.indexOf('--platform')
const platform = platformFlag === -1 ? process.platform : process.argv[platformFlag + 1]
// A binding built on an older glibc than this machine's, for a remote backend whose servers are
// older than the build container (build-linux-pty.mjs, docs/WSL.md 打包).
const bindingFlag = process.argv.indexOf('--pty-binding')
const bindingArg = bindingFlag === -1 ? null : process.argv[bindingFlag + 1]
const givenBinding = bindingArg ? path.resolve(bindingArg) : null
if (bindingFlag !== -1 && (!givenBinding || platform !== 'linux' || !forLinuxBackend.length || !existsSync(givenBinding))) {
  throw new Error('[bundle-backend] --pty-binding takes an existing binding for a Linux remote backend')
}
const PREBUILDS = { darwin: ['prebuilds/darwin-arm64', 'prebuilds/darwin-x64'], win32: ['prebuilds/win32-x64'], linux: ['build/Release/pty.node'] }
const prebuilds = PREBUILDS[platform]
if (!prebuilds) throw new Error(`[bundle-backend] no package for platform ${platform}`)
if (platform === 'linux' && process.platform !== 'linux') throw new Error('[bundle-backend] the Linux package builds on Linux: node-pty is compiled there')
const requireDaemon = createRequire(path.join(repo, 'packages/daemon/package.json'))
const ptyRoot = path.dirname(requireDaemon.resolve('node-pty/package.json'))
const ptyOut = path.join(out, 'node_modules', 'node-pty')
for (const piece of ['package.json', 'lib', ...(givenBinding ? [] : prebuilds)]) {
  const from = path.join(ptyRoot, piece)
  if (!existsSync(from)) throw new Error(`[bundle-backend] node-pty has no ${piece}`)
  cpSync(from, path.join(ptyOut, piece), { recursive: true, filter: (file) => !file.endsWith('.pdb') })
}
if (givenBinding) {
  mkdirSync(path.join(ptyOut, 'build/Release'), { recursive: true })
  cpSync(givenBinding, path.join(ptyOut, 'build/Release/pty.node'))
}
// node-pty ships its spawn-helper without the exec bit (see scripts/fix-node-pty-spawn-helper.mjs).
for (const piece of prebuilds) {
  const helper = path.join(ptyOut, piece, 'spawn-helper')
  if (existsSync(helper)) chmodSync(helper, 0o755)
}

// A cached binding may have been compiled on a newer Linux than this package supports.
if (platform === 'linux') {
  const binding = path.join(ptyOut, 'build/Release/pty.node')
  const baseline = givenBinding ? 'remote-legacy' : forLinuxBackend.length > 0 ? 'remote' : 'desktop'
  assertLinuxBindingCompatible(readFileSync(binding), baseline)
  createRequire(import.meta.url)(binding)
}

const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()
console.log(`[bundle-backend] daemon, core and mcp bundled for ${platform} at ${commit}`)
