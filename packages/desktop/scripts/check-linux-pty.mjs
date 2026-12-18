import assert from 'node:assert/strict'

export function checkTerminal(pty, cwd, env = process.env) {
  return new Promise((resolve, reject) => {
    const terminal = pty.spawn('/bin/sh', ['-c', 'read -r line; stty size; printf "PTY:%s\\n" "$line"'], { name: 'xterm-256color', cols: 80, rows: 24, cwd, env })
    let output = ''
    const timer = setTimeout(() => { terminal.kill(); reject(new Error('PTY check timed out')) }, 10_000)
    terminal.onData((data) => { output += data })
    terminal.onExit(({ exitCode }) => {
      clearTimeout(timer)
      try {
        assert.equal(exitCode, 0)
        assert.ok(output.includes('32 96'), `PTY resize: ${output}`)
        assert.ok(output.includes('PTY:ANTUMI_SMOKE'), `PTY input/output: ${output}`)
        resolve()
      } catch (error) { reject(error) }
    })
    terminal.resize(96, 32)
    terminal.write('ANTUMI_SMOKE\r')
  })
}
