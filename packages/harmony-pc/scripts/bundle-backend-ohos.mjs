// Bundles the app's backend programs for the HarmonyOS HAP: one ESM file each, run by
// harmonybrew's node inside the sandbox. node-pty resolves to the OHOS shim, whose binding is
// copied beside the bundles where ANTUMI_PTY_BINDING points.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { BACKEND_ENTRIES } from '../../desktop/scripts/backend-entries.mjs'

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(pkg, '../..')
const out = path.join(pkg, 'out', 'backend')

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

// Vite's `?raw` suffix imports a file's text; esbuild has no such loader, and the host reaches
// the phone helper's script through it.
const rawImports = {
  name: 'raw-imports',
  setup(context) {
    context.onResolve({ filter: /\?raw$/ }, (args) => ({
      path: path.resolve(args.resolveDir, args.path.slice(0, -'?raw'.length)),
      namespace: 'raw'
    }))
    context.onLoad({ filter: /.*/, namespace: 'raw' }, (args) => ({
      contents: readFileSync(args.path, 'utf8'),
      loader: 'text'
    }))
  }
}

// Some bundled CJS dependencies call require() at runtime; give the ESM output one.
const banner = `import { createRequire as __antumiRequire } from 'node:module';\nconst require = __antumiRequire(import.meta.url);\n`
const ptyBinding = path.join(repo, 'packages/pty-ohos/src/binding.ts')

for (const [name, entry] of BACKEND_ENTRIES) {
  await build({
    entryPoints: [path.join(repo, entry)],
    outfile: path.join(out, `${name}.mjs`),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // Absolute so esbuild never resolves the alias relative to the importing file.
    alias: { 'node-pty': ptyBinding },
    plugins: [rawImports],
    banner: { js: banner },
    logLevel: 'warning'
  })
}

// The host that serves the renderer and starts the programs above.
await build({
  entryPoints: [path.join(repo, 'packages/harmony-pc/src/host/host-main.ts')],
  outfile: path.join(out, 'host.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  plugins: [rawImports],
  banner: { js: banner },
  logLevel: 'warning'
})

cpSync(path.join(repo, 'packages/pty-ohos/build/pty.node'), path.join(out, 'pty.node'))

// Core falls back to this tarball beside its bundle when preparing the DeepSeek runtime; the
// desktop packager copies it too.
const dsh = path.join(repo, 'packages/dsh-runtime/dist/runtime.tgz')
if (existsSync(dsh)) {
  mkdirSync(path.join(out, 'plugins/dsh'), { recursive: true })
  cpSync(dsh, path.join(out, 'plugins/dsh/runtime.tgz'))
}

console.log(`[bundle-backend-ohos] ${BACKEND_ENTRIES.length} programs and the host bundled at ${out}`)
