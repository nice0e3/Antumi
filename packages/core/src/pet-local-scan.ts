import { readFile, readdir, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isCodexPetManifest, type PetLocalScanCandidate, type PetMetadata } from '@antumi/protocol'
import { CodexPetJson, readLocalPet } from './pet-package'

export type PetLocalScanOptions = { env?: NodeJS.ProcessEnv; home?: string; extraDirs?: string[]; platform?: NodeJS.Platform }

export async function scanLocalPets(installed: readonly PetMetadata[] = [], options: PetLocalScanOptions = {}): Promise<PetLocalScanCandidate[]> {
  const env = options.env ?? process.env, home = options.home ?? os.homedir(), platform = options.platform ?? process.platform
  const dirs = [
    ...(env.CODEX_HOME ? [path.join(env.CODEX_HOME, 'pets')] : []), path.join(home, '.codex', 'pets'),
    ...(platform === 'win32' ? [env.APPDATA, env.LOCALAPPDATA].filter((base): base is string => Boolean(base)).map((base) => path.join(base, 'codex', 'pets')) : []),
    ...(platform === 'darwin' ? [path.join(home, 'Library', 'Application Support', 'Codex', 'pets')] : []),
    path.join(home, '.petdex', 'pets'), ...(options.extraDirs ?? [])
  ]
  const visited = new Set<string>(), result: PetLocalScanCandidate[] = []
  const key = (value: string) => platform === 'win32' ? value.toLowerCase() : value
  for (const location of dirs) {
    const directory = await realpath(location).catch(() => null)
    if (!directory || visited.has(key(directory))) continue
    visited.add(key(directory))
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const sourcePath = await realpath(path.join(directory, entry.name)).catch(() => null)
      if (!sourcePath || visited.has(key(sourcePath))) continue
      visited.add(key(sourcePath))
      try {
        const { manifest } = await readLocalPet(sourcePath, 'codex')
        const raw = CodexPetJson.safeParse(JSON.parse(await readFile(path.join(sourcePath, 'pet.json'), 'utf8').catch(() => '{}')))
        const conflict = manifest.id === 'clay' || installed.some((item) => item.id === manifest.id)
        result.push({
          id: manifest.id, rawId: raw.success ? raw.data.id ?? entry.name : entry.name, name: manifest.name.en, description: manifest.description.en,
          format: isCodexPetManifest(manifest) ? 'codex' : 'antumi', source: 'codex', sourcePath, sourceLocation: location,
          ...(isCodexPetManifest(manifest) ? { spriteVersion: manifest.codex.spriteVersion } : {}),
          ...(manifest.author !== undefined ? { author: manifest.author } : {}), ...(manifest.license !== undefined ? { license: manifest.license } : {}),
          alreadyInstalled: installed.some((item) => item.id === manifest.id), ...(conflict ? { conflictId: manifest.id } : {})
        })
      } catch { /* A broken external directory is not an import candidate. */ }
    }
  }
  return result
}
