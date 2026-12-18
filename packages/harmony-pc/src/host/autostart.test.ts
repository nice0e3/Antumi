import { describe, expect, it } from 'vitest'
// The block the app writes into the user's ~/.zshrc; kept in plain TypeScript so it runs here.
import { hasAutostart, hasIncompleteAutostart, withoutAutostart, withAutostart } from '../../entry/src/main/ets/host/Autostart'

const EXISTING = 'export PATH="$HOME/bin:$PATH"\nalias ll="ls -l"\n'

describe('withAutostart', () => {
  it('appends a block that starts the exported launcher in autostart mode', () => {
    const rc = withAutostart(EXISTING)
    expect(rc.startsWith(EXISTING)).toBe(true)
    expect(rc).toContain('sh "$HOME/.antumi/bin/antumi-host" --autostart')
  })

  it('runs the launcher even when the export leaves it non-executable', () => {
    const rc = withAutostart('')
    expect(rc).toContain('[ -f "$HOME/.antumi/bin/antumi-host" ]')
    expect(rc).not.toContain('[ -x "$HOME/.antumi/bin/antumi-host" ]')
  })

  it('detaches the launcher and keeps its output off the terminal', () => {
    const rc = withAutostart('')
    expect(rc).toContain('setsid nohup')
    expect(rc).toContain('>/dev/null 2>&1')
    expect(rc).toContain('</dev/null')
    expect(rc).toMatch(/&\s*$|&\n/)
  })

  it('tells the user the terminal must stay resident, and when it may be closed', () => {
    const rc = withAutostart('')
    expect(rc).toContain('需要此终端常驻后台运行')
    expect(rc).toContain('关闭此终端 Antumi 将无法正常使用')
    expect(rc).toContain('下次打开 Antumi 应用会自动重启')
  })

  it('prints the notice only from the shell that starts the host, not a spare terminal', () => {
    const rc = withAutostart('')
    expect(rc).toContain("grep -q '[b]ackend/host.mjs'")
  })

  it('starts on a fresh line when the existing file has no trailing newline', () => {
    const rc = withAutostart('export FOO=1')
    expect(rc.startsWith('export FOO=1\n# >>>')).toBe(true)
  })

  it('changes nothing when the block is already there', () => {
    const once = withAutostart(EXISTING)
    expect(withAutostart(once)).toBe(once)
  })

  it('repairs a block an older version wrote, keeping the text around it', () => {
    const old = [
      EXISTING,
      '# >>> antumi host autostart >>>',
      '# Written by Antumi: starts the host when a login shell opens, with no terminal of its own.',
      'if [ -x "$HOME/.antumi/bin/antumi-host" ]; then',
      '  setsid nohup sh "$HOME/.antumi/bin/antumi-host" --autostart >/dev/null 2>&1 </dev/null &',
      '  disown 2>/dev/null || true',
      'fi',
      '# <<< antumi host autostart <<<',
      'export AFTER=1',
      ''
    ].join('\n')
    const rc = withAutostart(old)
    expect(rc).not.toContain('[ -x "$HOME/.antumi/bin/antumi-host" ]')
    expect(rc).toContain('[ -f "$HOME/.antumi/bin/antumi-host" ]')
    expect(rc.startsWith(EXISTING)).toBe(true)
    expect(rc.endsWith('export AFTER=1\n')).toBe(true)
    expect(rc.match(/>>> antumi host autostart >>>/g)).toHaveLength(1)
  })

  it('leaves an interrupted block alone instead of dropping the text after it', () => {
    const broken = `${EXISTING}# >>> antumi host autostart >>>\nsetsid nohup sh`
    expect(withAutostart(broken)).toBe(broken)
  })

  it('leaves an interrupted block alone even when text follows it', () => {
    const broken = `${EXISTING}# >>> antumi host autostart >>>\nsetsid nohup sh\nexport KEPT=1\n`
    expect(withAutostart(broken)).toBe(broken)
  })
})

describe('hasAutostart', () => {
  it('is true only for a complete block', () => {
    expect(hasAutostart(withAutostart(EXISTING))).toBe(true)
    expect(hasAutostart('# >>> antumi host autostart >>>')).toBe(false)
    expect(hasAutostart(EXISTING)).toBe(false)
  })
})

describe('hasIncompleteAutostart', () => {
  it('is true only for a start marker with no end marker', () => {
    expect(hasIncompleteAutostart('# >>> antumi host autostart >>>')).toBe(true)
    expect(hasIncompleteAutostart(withAutostart(EXISTING))).toBe(false)
    expect(hasIncompleteAutostart(EXISTING)).toBe(false)
  })
})

describe('withoutAutostart', () => {
  it('removes the block and leaves the rest of the file as it was', () => {
    const rc = withAutostart(EXISTING)
    expect(withoutAutostart(rc)).toBe(EXISTING)
    expect(withoutAutostart(EXISTING)).toBe(EXISTING)
  })

  it('leaves a truncated block alone so the text after it survives', () => {
    const truncated = `${EXISTING}# >>> antumi host autostart >>>\nif [ -f "$HOME/.antumi/bin/antumi-host" ]; then\n  setsid nohup sh "$H`
    expect(withoutAutostart(truncated)).toBe(truncated)
  })

  it('removes a block even when text was appended to its line', () => {
    const squashed = `${EXISTING}# >>> antumi host autostart >>># <<< antumi host autostart <<<\nexport AFTER=1\n`
    expect(withoutAutostart(squashed)).toBe(`${EXISTING}export AFTER=1\n`)
  })
})
