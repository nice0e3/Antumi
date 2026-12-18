import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appTasks } from '@ohos/hvigor-ohos-plugin';

// A stale rawfile would build a "version-consistent" old package: runtime-version is written last
// by scripts/package.mjs, so a rawfile tree left half-updated still validates on the device. The
// guard is a load-time comparison with the repo version, before any task runs. cwd is the anchor
// because hvigor compiles this file into its cache and runs it from elsewhere.
function projectRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(path.join(dir, 'build-profile.json5'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`[antumi] no project root above ${process.cwd()}`);
    dir = parent;
  }
}

const root = projectRoot();
const expected = JSON.parse(readFileSync(path.join(root, '..', '..', 'package.json'), 'utf8')).version;
const runtimeVersionFile = path.join(root, 'entry', 'src', 'main', 'resources', 'rawfile', 'runtime-version');
const present = existsSync(runtimeVersionFile) ? readFileSync(runtimeVersionFile, 'utf8').trim() : '';
if (present !== expected) {
  throw new Error(
    `[antumi] rawfile runtime-version is ${present || 'missing'} but the repo is ${expected}; ` +
    'run scripts/package.mjs to refresh the rawfile before building'
  );
}

export default {
  system: appTasks,
  plugins: []
};
