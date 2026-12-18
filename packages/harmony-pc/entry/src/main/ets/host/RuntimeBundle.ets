import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
// @ohos.file.fs has no chmod API; deprecated @ohos.fileio is the only ArkTS way to set modes.
import fileIO from '@ohos.fileio';
import { LAUNCHER_NAME, antumiDir, launcherPath, runtimeDir, versionsDir } from './Paths';
import { HOST_SCRIPT, VERSION_FILE, runtimeComplete, versionsToKeep } from './RuntimeLayout';

// Exports the renderer and backend carried in rawfile into ~/.antumi/runtime, where the user's own
// node runs them. The app cannot execute them itself, and its sandbox is invisible to the host.

const VERSION_RAWFILE = 'runtime-version';
const LAUNCHER_RAWFILE = LAUNCHER_NAME;
// resourceManager is not Sendable, so the export cannot move to a task pool; instead the walk
// yields to the event loop this often, keeping the UI painting through the ~52 MiB copy.
const YIELD_EVERY_FILES = 4;

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function exists(path: string): boolean {
  try {
    return fs.accessSync(path);
  } catch (error) {
    return false;
  }
}

function writeFile(path: string, content: Uint8Array): void {
  const file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    fs.writeSync(file.fd, content.buffer);
  } finally {
    fs.closeSync(file);
  }
}

function writeText(path: string, text: string): void {
  const file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    fs.writeSync(file.fd, text);
  } finally {
    fs.closeSync(file);
  }
}

// getRawFileListSync names the entries of one directory: a file yields content, a folder does not,
// so a failed read means recurse. getRawFileContentSync is the only way to tell them apart.
async function extract(context: common.Context, rel: string, dest: string): Promise<void> {
  // A file entry may be listed before its sibling directories, so the destination of this level
  // must exist before the first openSync(CREATE).
  if (!exists(dest)) fs.mkdirSync(dest, true);
  let entries: string[] = [];
  try {
    entries = context.resourceManager.getRawFileListSync(rel);
  } catch (error) {
    // Throwing keeps ensure() from writing the version marker over an empty runtime tree.
    throw new Error(`list rawfile ${rel} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  let sinceYield = 0;
  for (const entry of entries) {
    const childRel = rel === '' ? entry : `${rel}/${entry}`;
    const childDest = `${dest}/${entry}`;
    let content: Uint8Array | null = null;
    try {
      content = context.resourceManager.getRawFileContentSync(childRel);
    } catch (error) {
      content = null;
    }
    if (content !== null) {
      writeFile(childDest, content);
    } else {
      if (!exists(childDest)) fs.mkdirSync(childDest, true);
      await extract(context, childRel, childDest);
    }
    // The copy is file-at-a-time synchronous; handing the loop back between files is what keeps
    // the waiting page animating while it runs.
    sinceYield += 1;
    if (sinceYield >= YIELD_EVERY_FILES) {
      sinceYield = 0;
      await sleep(0);
    }
  }
}

// The HAP's versionName is display-only; this is the version of the renderer and backend inside it.
export function runtimeVersion(context: common.Context): string {
  const bytes = context.resourceManager.getRawFileContentSync(VERSION_RAWFILE);
  const version = util.TextDecoder.create('utf-8').decodeToString(bytes).trim();
  if (version === '') throw new Error(`rawfile ${VERSION_RAWFILE} is empty`);
  return version;
}

// chmod can be a no-op on some OpenHarmony paths (T3); V0 checks whether the host can read what this
// wrote. The modes are still set so a filesystem that honors them gets the cross-user access.
async function fixModes(path: string): Promise<void> {
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(path).isDirectory();
  } catch (error) {
    return;
  }
  try {
    fileIO.chmodSync(path, isDirectory ? 0o755 : 0o644);
  } catch (error) {
    console.error(`[antumi] chmod ${path} failed: ${JSON.stringify(error)}`);
  }
  if (!isDirectory) return;
  try {
    let sinceYield = 0;
    for (const name of fs.listFileSync(path)) {
      await fixModes(`${path}/${name}`);
      sinceYield += 1;
      if (sinceYield >= YIELD_EVERY_FILES) {
        sinceYield = 0;
        await sleep(0);
      }
    }
  } catch (error) {
    console.error(`[antumi] list ${path} failed: ${JSON.stringify(error)}`);
  }
}

function markerOf(dir: string): string | null {
  try {
    return fs.readTextSync(`${dir}/${VERSION_FILE}`)
  } catch (error) {
    return null
  }
}

// Whether this HAP was packed with the remote backend's archives (packages/harmony-pc/scripts);
// without them there is nothing to demand of an installed tree.
function carriesLinuxBackend(context: common.Context): boolean {
  try {
    return context.resourceManager.getRawFileListSync('linux-backend').length > 0;
  } catch (error) {
    return false;
  }
}

// A matching marker alone is not enough: an interrupted export can leave both directories while the
// host entry the launcher runs is missing.
function installed(dir: string, version: string, linuxBackend: boolean): boolean {
  return runtimeComplete(
    version,
    markerOf(dir),
    exists(`${dir}/web`),
    exists(`${dir}/backend`),
    exists(`${dir}/backend/${HOST_SCRIPT}`),
    // A build that carries the archives demands their export; one packed without them demands nothing.
    !linuxBackend || exists(`${dir}/linux-backend`)
  );
}

// Named versions a launch must not remove: the one it exports, the one `current` named before, and
// the one a live host reports, whose detached core and daemon still run from that directory. The
// staging of this launch is the only staging kept; one left by an interrupted earlier export is
// debris this launch can finally remove, now that removal walks the tree.
function keepVersion(name: string, staging: string, keep: string[]): boolean {
  return name === staging || keep.includes(name);
}

// fs has no recursive removal and rmdir refuses a non-empty tree, so the walk unlinks the leaves
// first and the directories after. What cannot go (a file a running host still holds) stays for
// the next launch to retry.
async function removeTree(path: string): Promise<void> {
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(path).isDirectory();
  } catch (error) {
    return;
  }
  if (!isDirectory) {
    fs.unlinkSync(path);
    return;
  }
  let sinceYield = 0;
  for (const name of fs.listFileSync(path)) {
    await removeTree(`${path}/${name}`);
    sinceYield += 1;
    if (sinceYield >= YIELD_EVERY_FILES) {
      sinceYield = 0;
      await sleep(0);
    }
  }
  fs.rmdirSync(path);
}

// Returns the version directory holding web/ and backend/, exporting it first when needed. The
// previous version is kept until the next launch, so a host started from either still finds its files.
export async function ensure(
  context: common.Context,
  home: string,
  version: string,
  runningVersion: string
): Promise<string> {
  if (home === '') throw new Error('HOME is not set');
  const antumi = antumiDir(home);
  const runtimeDirPath = runtimeDir(home);
  const versionsDirPath = versionsDir(home);
  const versionDir = `${versionsDirPath}/${version}`;
  const staging = `${versionsDirPath}/.staging-${version}`;

  const binDir = `${antumi}/bin`;
  if (!exists(binDir)) fs.mkdirSync(binDir, true);
  const launcher = launcherPath(home);
  writeFile(launcher, context.resourceManager.getRawFileContentSync(LAUNCHER_RAWFILE));
  try {
    fileIO.chmodSync(launcher, 0o755);
  } catch (error) {
    console.error(`[antumi] chmod ${launcher} failed: ${JSON.stringify(error)}`);
  }

  const linuxBackend = carriesLinuxBackend(context);
  if (!installed(versionDir, version, linuxBackend)) {
    await sleep(0);
    // A staging left by an interrupted export holds a partial tree; rmdir alone could never move it.
    await removeTree(staging);
    fs.mkdirSync(staging, true);
    await extract(context, 'web', `${staging}/web`);
    await extract(context, 'backend', `${staging}/backend`);
    if (linuxBackend) await extract(context, 'linux-backend', `${staging}/linux-backend`);
    // Written only after both trees extracted: a throw above leaves no marker, so the next launch retries.
    writeText(`${staging}/${VERSION_FILE}`, version);

    // The version rename is the commit; until it happens, the old directory stays usable.
    await removeTree(versionDir);
    fs.renameSync(staging, versionDir);
    await fixModes(versionDir);
  }

  // Rewritten on every launch, installed or not: the launcher reads runtime/current to pick the
  // version it runs, and a launch that exported a version but stopped before writing current would
  // otherwise leave the next launch believing itself complete with nothing to run.
  let previous = '';
  try {
    previous = fs.readTextSync(`${runtimeDirPath}/current`).trim();
  } catch (error) {
    previous = '';
  }
  writeText(`${runtimeDirPath}/current.tmp`, version);
  fs.renameSync(`${runtimeDirPath}/current.tmp`, `${runtimeDirPath}/current`);

  const keep = versionsToKeep(version, previous, runningVersion);
  try {
    for (const name of fs.listFileSync(versionsDirPath)) {
      if (keepVersion(name, staging, keep)) continue;
      // A host running from an older version may still hold its files; the next launch retries.
      try {
        await removeTree(`${versionsDirPath}/${name}`);
      } catch (error) {
        console.error(`[antumi] prune ${name} failed: ${JSON.stringify(error)}`);
      }
    }
  } catch (error) {
    console.error(`[antumi] list ${versionsDirPath} failed: ${JSON.stringify(error)}`);
  }

  return versionDir;
}
