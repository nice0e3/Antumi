import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { antigravityLoginScript } from './antigravity-account'

const exec = promisify(execFile)

// Substitute two plain Node processes for the packaged ACP executable and its worker. The
// worker inherits both pipe ends; killing only its launcher cannot close those handles.
async function simulate(mode: string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'antumi-acp-exit-'))
  const launcher = path.join(dir, 'launcher.cjs')
  const worker = path.join(dir, 'worker.cjs')
  const marker = (name: string) => path.join(dir, name)
  const redirect = path.join(dir, 'entry.cjs')
  const browser = path.join(dir, 'test-browser.exe')
  if (mode === 'stubborn') {
    // A distinct image, as when the worker launches the user's browser.
    await copyFile(process.execPath, browser)
    await writeFile(marker('witness.cjs'), `
      const fs = require('node:fs');
      fs.writeFileSync('witness.ready', 'yes');
      const deadline = Date.now() + 20000;
      const timer = setInterval(() => {
        if (fs.existsSync('witness.stop') || Date.now() >= deadline) {
          fs.writeFileSync('witness.stopped', 'yes'); clearInterval(timer);
        }
      }, 50);`)
  }
  await writeFile(redirect, `
    const cp = require('node:child_process'), fs = require('node:fs'), spawn = cp.spawn;
    cp.spawn = (file, args, options) => {
      if (file !== 'fixture-acp') return spawn(file, args, options);
      fs.writeFileSync('hidden', JSON.stringify(options.windowsHide === true));
      return spawn(process.execPath, [${JSON.stringify(launcher)}], options);
    };`)
  await writeFile(launcher, `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, [${JSON.stringify(worker)}], { stdio: 'inherit', windowsHide: true, detached: process.platform === 'win32' });
    // As a one-file launcher does: SIGTERM is passed on, SIGKILL cannot be.
    process.on('SIGTERM', () => child.kill('SIGTERM'));
    child.on('exit', code => { require('node:fs').writeFileSync('reaped', String(code)); });`)
  await writeFile(worker, `
    const fs = require('node:fs');
    fs.writeFileSync('worker.pid', String(process.pid));
    console.error('Test ACP diagnostic: https://example.invalid/offline');
    if (${JSON.stringify(mode)} === 'stubborn') {
      const witness = require('node:child_process').spawn(${JSON.stringify(browser)}, ['witness.cjs'], {stdio:['ignore','ignore','inherit'],windowsHide:true,detached:true});
      fs.writeFileSync('witness.pid', String(witness.pid));
      witness.unref();
    }
    const lingers = ${JSON.stringify(mode === 'stubborn' || mode === 'lingering')};
    const guard = setTimeout(() => process.exit(70), lingers ? 15000 : 2200);
    const lines = require('node:readline').createInterface({input:process.stdin});
    lines.on('line', async line => {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize' && ${JSON.stringify(mode)} === 'stubborn') for(let i=0;i<50 && !fs.existsSync('witness.ready');i++) await new Promise(r=>setTimeout(r,50));
      console.log(JSON.stringify({id, ...(method === 'authenticate' && ${JSON.stringify(mode)} === 'reject'
        ? {error:{message:'test rejection'}} : {result:{}})}));
    });
    process.stdin.on('end', () => {
      fs.writeFileSync('worker.eof', 'yes');
      if (!lingers) clearTimeout(guard);
    });`)
  try {
    const result = await exec(process.execPath, ['-r', redirect, '-e', antigravityLoginScript, 'fixture-acp'], { cwd: dir, timeout: 8000 }).then(
      value => ({ ...value, code: 0 }), (error: { stdout: string; stderr: string; code: number | string }) => error)
    const pid = Number(await readFile(marker('worker.pid'), 'utf8'))
    let alive = true
    try { process.kill(pid, 0) } catch { alive = false }
    let witnessAlive = false
    if (mode === 'stubborn') {
      const witness = Number(await readFile(marker('witness.pid'), 'utf8'))
      try { process.kill(witness, 0); witnessAlive = true } catch { /* no longer running */ }
    }
    return { witnessAlive, code: result.code, output: result.stdout + result.stderr, hidden: await readFile(marker('hidden'), 'utf8'),
      eof: await readFile(marker('worker.eof'), 'utf8').catch(() => null), reaped: await readFile(marker('reaped'), 'utf8').catch(() => null), alive }
  } finally {
    if (mode === 'stubborn') {
      await writeFile(marker('witness.stop'), 'stop')
      for (let i = 0; i < 20 && !await readFile(marker('witness.stopped'), 'utf8').catch(() => null); ++i) await wait(60)
    }
    // Windows may still have the copied executable mapped just after the witness acknowledges shutdown.
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
  }
}

it.each(['accept', 'reject'])('finishes %s after the ACP worker sees EOF and its launcher reaps it', async mode => {
  const result = await simulate(mode)
  expect(result).toMatchObject({ code: mode === 'accept' ? 0 : 1, hidden: 'true', eof: 'yes', reaped: '0', alive: false })
  expect(result.output).toContain('Test ACP diagnostic: https://example.invalid/offline')
  expect(result.output).toContain(mode === 'accept' ? 'Google sign-in complete.' : 'test rejection')
  // Windows signs in over a pipe, where a bare \n would leave the panel's next line indented.
  if (process.platform === 'win32') expect(result.output).not.toMatch(/(^|[^\r])\n/)
})

it.skipIf(process.platform === 'win32')('stops a worker that ignores EOF through its launcher, never orphaning it', async () => {
  const result = await simulate('lingering')
  expect(result).toMatchObject({ code: 0, eof: 'yes', alive: false })
}, 10000)

it.runIf(process.platform === 'win32')('stops a stubborn Windows ACP worker without terminating another executable it opened', async () => {
  const result = await simulate('stubborn')
  expect(result).toMatchObject({ code: 0, eof: 'yes', alive: false, witnessAlive: true })
}, 10000)
