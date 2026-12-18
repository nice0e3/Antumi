import { randomUUID } from 'node:crypto'
import { readdir, mkdir, copyFile, rm, constants } from 'node:fs/promises'
import path from 'node:path'
import { linkShared } from '../../agent-account-home'
import type { AccountSupport } from '../agent-adapter'
import { antigravityBrowserEnv } from './antigravity-browser'
import { requireAntigravity } from './antigravity-runtime'
import { type AntigravityBackend, ANTIGRAVITY_STRIPPED_ENV, activeAntigravityBackend, defaultGeminiHome, agyCliCommand, ensureOAuthSettings, requireAgyCli } from './antigravity-backend'
import { hasAnyAntigravityCredential, readAntigravityIdentity, syncAfterAntigravityLogin } from './antigravity-credentials'

async function prepare(home: string): Promise<void> {
  const own = defaultGeminiHome()
  const names = await readdir(own).catch(() => [])
  const privateEntries = new Set(['antigravity-acp', 'antigravity-cli', 'antigravity-cli-acp', 'antigravity-acp-meta.json', 'jetski-standalone-oauth-token', 'tmp'])
  const shared = names.filter(name => !privateEntries.has(name) && !name.endsWith('.lock'))
  await linkShared(home, own, shared.map(name => ({ name })))
  // Windows may refuse file symlinks; preserve global rules without replacing account files.
  if (shared.includes('GEMINI.md') && path.resolve(home) !== path.resolve(own)) {
    await copyFile(path.join(own, 'GEMINI.md'), path.join(home, 'GEMINI.md'), constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
  }
  await linkShared(path.join(home, 'antigravity-acp'), path.join(own, 'antigravity-acp'), [{ name: 'conversations', create: 'dir' }])
  await mkdir(path.join(home, 'antigravity-cli-acp'), { recursive: true, mode: 0o700 })
}

async function beforeRemove(home: string): Promise<void> {
  const source = path.join(home, 'antigravity-cli-acp', 'conversations')
  const files = (await readdir(source, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })).filter(entry => entry.isFile())
  if (!files.length) return
  const destination = path.join(defaultGeminiHome(), 'antigravity-cli-acp', 'archived-conversations', path.basename(home))
  await mkdir(destination, { recursive: true, mode: 0o700 })
  // A fresh prefix keeps DB/WAL/metadata together without replacing an earlier archive.
  const existing = new Set(await readdir(destination))
  const prefix = files.some(entry => existing.has(entry.name)) ? randomUUID() + '-' : ''
  for (const entry of files) {
    const file = path.join(source, entry.name)
    await copyFile(file, path.join(destination, prefix + entry.name), constants.COPYFILE_EXCL)
  }
  // Copying exclusively also works across volumes; retain all originals on copy failure.
  for (const entry of files) await rm(path.join(source, entry.name))
}

export async function antigravityAccountSignedIn(home?: string, backend?: AntigravityBackend): Promise<boolean> {
  return hasAnyAntigravityCredential(home, backend)
}

// The one-file ACP launcher starts a worker from the same executable. A browser it launched
// is NOT part of the server: never use taskkill /T. Pin each process handle before rechecking
// its image, birth time and parent, so a recycled PID cannot identify a different process.
const stopWindowsAcpWorkers = String.raw`
$ErrorActionPreference = 'Stop'
function Stop-AcpWorkers([Diagnostics.Process] $parent, [string] $image) {
  $parentId = $parent.Id
  foreach ($row in (Get-CimInstance Win32_Process -Filter "ParentProcessId=$parentId" -Property ProcessId,ExecutablePath)) {
    if ($row.ExecutablePath -ine $image) { continue }
    $worker = $null
    try {
      $worker = [Diagnostics.Process]::GetProcessById([int]$row.ProcessId)
      $null = $worker.Handle
      if ($worker.MainModule.FileName -ine $image -or $worker.StartTime -lt $parent.StartTime) { continue }
      if (!(Get-CimInstance Win32_Process -Filter "ProcessId=$($worker.Id) AND ParentProcessId=$parentId" -Property ProcessId)) { continue }
      Stop-AcpWorkers $worker $image
      if (!$worker.HasExited) { $worker.Kill(); [void]$worker.WaitForExit(300) }
    } catch [ArgumentException] { } catch [InvalidOperationException] { }
    finally { if ($worker) { $worker.Dispose() } }
  }
}
$root = [Diagnostics.Process]::GetProcessById([int]$env:ANTUMI_ACP_LAUNCHER_PID)
try { $null = $root.Handle; Stop-AcpWorkers $root $root.MainModule.FileName } finally { $root.Dispose() }
`

// Run in a daemon-owned terminal so closing settings cannot interrupt browser authorization.
// Only initialize/authenticate are sent: no session or model request is needed to sign in.
export const antigravityLoginScript = String.raw`
const { spawn, spawnSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { ELECTRON_RUN_AS_NODE, ...childEnv } = process.env;
const piped = process.platform === 'win32';
const diagnostics = piped ? process.stdout : process.stderr;
// A pipe has no tty to turn \n into a new line, and the terminal panel draws exactly what it gets.
const write = text => diagnostics.write(piped ? String(text).replace(/\r?\n/g, '\r\n') : text);
const report = message => write(message + '\n');
const say = message => process.stdout.write(message + (piped ? '\r\n' : '\n'));
const child = spawn(process.argv[1], process.platform === 'linux' ? ['--uid='] : [], { env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
// Never give a browser descended from ACP a handle into the daemon-owned terminal.
child.stderr.on('data', write);
let finished = false;
let grace;
function stopOwnedServer() {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      const shell = require('node:path').join(process.env.SystemRoot || 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const stopped = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', ${JSON.stringify(stopWindowsAcpWorkers)}], {
        windowsHide: true, stdio: 'ignore', timeout: 5000, env: { ...childEnv, ANTUMI_ACP_LAUNCHER_PID: String(child.pid) }
      });
      if (stopped.status !== 0) report('Could not confirm Antigravity worker cleanup.');
      child.kill('SIGKILL');
    } else {
      // A one-file launcher forwards SIGTERM to its worker; SIGKILL would orphan it.
      child.kill();
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    }
  }
  child.stderr.off('data', write);
  child.stderr.destroy();
  child.stdout.destroy();
  child.stdin.destroy();
}
function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  process.exitCode = code;
  // EOF lets the worker unwind and the launcher reap it, even when stdout is inherited.
  child.stdin.end();
  grace = setTimeout(stopOwnedServer, 2000);
  grace.unref();
}
const timer = setTimeout(() => { report('Google sign-in timed out. Please retry.'); finish(1); }, 330000);
child.on('error', (error) => { report(error.message); finish(1); });
child.on('close', (code) => {
  clearTimeout(timer);
  clearTimeout(grace);
  if (!finished) process.exitCode = code || 1;
});
child.stdin.on('error', () => finish(1));
process.on('SIGINT', () => finish(1));
process.on('SIGTERM', () => finish(1));
function send(id, method, params) { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }
createInterface({ input: child.stdout }).on('line', (line) => {
  if (finished) return;
  let frame;
  try { frame = JSON.parse(line); } catch { return; }
  if (frame.id !== 1 && frame.id !== 2) return;
  if (frame.error) { report(frame.error.message || 'Google sign-in failed'); finish(1); return; }
  if (!('result' in frame)) return;
  if (frame.id === 1) {
    say('Complete Google sign-in in your browser.');
    send(2, 'authenticate', { methodId: 'oauth-personal' });
  } else { say('Google sign-in complete.'); finish(0); }
});
send(1, 'initialize', { protocolVersion: 1, clientInfo: { name: 'antumi', version: '1' }, clientCapabilities: {} });
`

export const antigravityAccounts: AccountSupport = {
  env: (home) => ({ GEMINI_HOME: home }),
  prepare,
  beforeRemove,
  identity: async (home) => ({ email: (await readAntigravityIdentity(home)).email }),
  login: [],
  logout: [],
  authCommand: async (action, home) => {
    // The packaged core's executable is Electron. Only its inline Node helpers need this flag.
    const helperEnv: Record<string, string> = home ? { GEMINI_HOME: home } : {}
    const nodeEnv = process.versions.electron ? { ...helperEnv, ELECTRON_RUN_AS_NODE: '1' } : helperEnv
    if (action === 'logout') return {
      command: process.execPath,
      args: ['-e', "const fs = require('node:fs'); const path = require('node:path'); const configured = process.env.GEMINI_HOME || process.argv[1]; const home = configured.startsWith('~/') ? path.join(require('node:os').homedir(), configured.slice(2)) : configured; for (const file of ['antigravity-acp/acp_token.json', 'antigravity-cli-acp/antigravity-oauth-token', 'antigravity-acp-meta.json']) fs.rmSync(path.join(home, file), { force: true });", defaultGeminiHome()],
      env: nodeEnv
    }
    const backend = await activeAntigravityBackend()
    await ensureOAuthSettings(backend, home)
    if (backend === 'agy-cli') {
      const command = agyCliCommand(await requireAgyCli(), home, true)
      return { ...command, backend, unsetEnv: [...ANTIGRAVITY_STRIPPED_ENV], env: { ...command.env, ...antigravityBrowserEnv() } }
    }
    // The Windows GUI executable has reliable stdout/exit status over pipes, not ConPTY.
    return { backend, ...(process.platform === 'win32' ? { io: 'pipe' as const } : {}), unsetEnv: [...ANTIGRAVITY_STRIPPED_ENV], command: process.execPath, args: ['-e', antigravityLoginScript, await requireAntigravity()], env: { ...nodeEnv, PYTHONUNBUFFERED: '1', AGY_ACP_FORCE_FILE_STORAGE: '1', ...antigravityBrowserEnv() } }
  },
  afterLogin: async (home, backend) => {
    const resolved: AntigravityBackend = backend === 'agy-cli' || backend === 'managed-acp' ? backend : await activeAntigravityBackend()
    await syncAfterAntigravityLogin(home, resolved)
  }
}
