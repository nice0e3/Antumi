import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'

const directory = fileURLToPath(new URL('../', import.meta.url))
await rm(path.join(directory, 'dist'), { recursive: true, force: true })
await build({
  entryPoints: [path.join(directory, 'src/index.ts')], outfile: path.join(directory, 'dist/index.js'),
  bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['zod']
})
await build({
  entryPoints: [path.join(directory, 'src/page-bridge.ts')], outfile: path.join(directory, 'dist/page.js'),
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022'
})
const compiler = fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json')))
execFileSync(process.execPath, [compiler, '-p', path.join(directory, 'tsconfig.build.json')], { stdio: 'inherit' })
execFileSync(process.execPath, [compiler, '-p', path.join(directory, 'tsconfig.page.build.json')], { stdio: 'inherit' })
// Declarations are generated from the canonical protocol, never copied by hand.
const declarations = path.join(directory, 'dist/types')
for (const file of await readdir(declarations, { recursive: true })) {
  if (!file.endsWith('.d.ts')) continue
  const name = path.join(declarations, file)
  const text = await readFile(name, 'utf8')
  // Both `from './x'` and the `import("./x")` tsc writes for an inferred type: NodeNext needs the extension.
  await writeFile(name, text.replace(/(from |import\()(['"])(\.[^'"]+)\2/g, (match, lead, quote, specifier) => {
    return path.extname(specifier) ? match : `${lead}${quote}${specifier}.js${quote}`
  }))
}
