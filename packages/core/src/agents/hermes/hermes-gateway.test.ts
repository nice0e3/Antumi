import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { looksLikeHermesGateway, startFromTable, startTimesAgree, stopPrivateGateway, type GatewayProcessOps } from './hermes-gateway'

// A gateway Antumi may be told to stop, without one to stop: the process table is a set of answers this
// reads, and the home is a real directory so a record's path is resolved the way one would be.
type Fake = {
  home: string
  signals: Array<{ pid: number; force: boolean }>
  dead: Set<number>
  ops: GatewayProcessOps
}

// One home may hold a record of a gateway other than the one it last ran: a PID record left over from a start
// that died, next to a lock a newer one wrote. Each PID here has its own clock and its own command line, the
// way a real table answers each one on its own.
type Process = { born: number; command: string | null }

// The table this reads by default: one gateway, born when the records in the fixture were written, running the
// gateway it was started as.
const GATEWAY: Process = { born: 1_700_000_000_000, command: 'python /opt/hermes/bin/hermes gateway run' }

const TEMPORARY: string[] = []

// A gateway's answer to a signal: one that goes when it is asked, and one that stays.
const table = (home: string, over: { dead?: readonly number[]; processes?: Record<number, Process>; clock?: Array<number | null>; yields?: boolean | 'force' } = {}): Fake => {
  let read = 0
  // Every PID the fake knows, whether or not a record names it: the last word of a table that will not answer.
  const known: Record<number, Process> = { ...over.processes }
  const answer: Fake = {
    home,
    signals: [],
    dead: new Set(over.dead ?? []),
    ops: {
      alive: (pid: number) => !answer.dead.has(pid),
      // A list runs out into no answer, the way a process table that will not answer reads as one.
      startTime: async (pid: number) => (over.clock === undefined ? known[pid]?.born ?? GATEWAY.born : over.clock[read++] ?? null),
      // An empty read is no answer at all rather than an empty one, so a PID the table cannot name reads as none.
      commandLine: async (pid: number) => (known[pid] ? known[pid].command : GATEWAY.command),
      // A signal a gateway obeys takes it out of the table; one it does not, leaves it standing.
      terminate: async (pid: number, force: boolean) => {
        answer.signals.push({ pid, force })
        if (over.yields === undefined || over.yields === true || (over.yields === 'force' && force)) answer.dead.add(pid)
      },
      sleep: async () => {}
    }
  }
  return answer
}

// A private home with a record in it, written the way Hermes writes one: the PID, the moment it was born,
// the home the gateway ran on and the argv it was started with.
const home = async (fields: Record<string, unknown> = {}, files: Record<string, Record<string, unknown>> = {}): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hermes-gateway-'))
  TEMPORARY.push(dir)
  for (const [name, body] of Object.entries({ 'gateway.pid': { pid: 4242, start_time: 1_700_000_000_000, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'], hermes_home: dir, ...fields }, ...files })) {
    await writeFile(path.join(dir, name), JSON.stringify({ ...body, hermes_home: body.hermes_home ?? dir }), 'utf8')
  }
  return dir
}

afterEach(async () => {
  await Promise.all(TEMPORARY.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('what counts as a gateway command line', () => {
  it('reads the CLI, its module and its packaged runners as the gateway', () => {
    expect(looksLikeHermesGateway('hermes gateway run')).toBe(true)
    expect(looksLikeHermesGateway('hermes gateway')).toBe(true)
    expect(looksLikeHermesGateway('python -m hermes_cli.main gateway run')).toBe(true)
    expect(looksLikeHermesGateway('/usr/bin/python /opt/hermes/gateway/run.py --port 1')).toBe(true)
    expect(looksLikeHermesGateway('python -m gateway.run')).toBe(true)
    expect(looksLikeHermesGateway('/opt/hermes/bin/hermes-gateway')).toBe(true)
    expect(looksLikeHermesGateway('desktop-gateway.py')).toBe(true)
    // A flag's operand is not the subcommand: `-p ops` names a profile, and `run` is still the action.
    expect(looksLikeHermesGateway('hermes -p ops gateway run')).toBe(true)
  })

  it('reads the CLI the way a record on this machine spells it', () => {
    // A real gateway.pid written by Hermes itself, read back on the one host where the process table would not
    // answer: the CLI there is a script run by an interpreter, not an executable named hermes.
    const argv = ['/Users/mac/.hermes/hermes-agent/hermes_cli/main.py', 'gateway', 'run', '--external-supervisor']
    expect(looksLikeHermesGateway(argv.join(' '))).toBe(true)
    expect(looksLikeHermesGateway('python /Users/mac/.hermes/hermes-agent/hermes_cli/main.py gateway run')).toBe(true)
    // The module spelling of the same program, and the restart that runs the same runtime in-process.
    expect(looksLikeHermesGateway('python -m hermes_cli.main gateway restart')).toBe(true)
    expect(looksLikeHermesGateway('python3 /opt/hermes/hermes_cli/main.py gateway restart')).toBe(true)
    // A gateway-level flag may precede the action; the spelled-out CLI carries no name to read.
    expect(looksLikeHermesGateway('python /opt/hermes/hermes_cli/main.py gateway --accept-hooks run')).toBe(true)
    // Windows spells the same path with backslashes.
    expect(looksLikeHermesGateway('C:\\hermes\\hermes_cli\\main.py gateway run')).toBe(true)
  })

  it('refuses a client of the gateway and anything that merely carries the word', () => {
    expect(looksLikeHermesGateway('hermes acp')).toBe(false)
    expect(looksLikeHermesGateway('hermes gateway status')).toBe(false)
    expect(looksLikeHermesGateway('hermes gateway --help')).toBe(false)
    expect(looksLikeHermesGateway('hermes gateway -h')).toBe(false)
    expect(looksLikeHermesGateway('hermes gateway stop')).toBe(false)
    expect(looksLikeHermesGateway('python -m tui_gateway')).toBe(false)
    expect(looksLikeHermesGateway('vi /repo/hermes-gateway.ts')).toBe(false)
    // The module and the script are not the CLI: `python -m hermes_cli` on its own is the CLI without a
    // gateway, and `main.py` under another package is another program.
    expect(looksLikeHermesGateway('python -m hermes_cli.main gateway stop')).toBe(false)
    expect(looksLikeHermesGateway('python /repo/other_cli/main.py gateway run')).toBe(false)
    expect(looksLikeHermesGateway('')).toBe(false)
  })
})

describe('reading a clock off the process table', () => {
  it('reads the one spelling a C locale answers in', () => {
    // The reading is put on the scale a record's `start_time` is written in, so the two compare on one unit.
    const instant = (text: string) => new Date(text).getTime() / 10
    expect(startFromTable('Wed Dec  9 11:27:10 2026')).toBe(instant('Wed Dec  9 11:27:10 2026'))
    // ps pads the day of the month, so the column is read rather than counted.
    expect(startFromTable('Wed Dec  1 11:27:10 2026')).toBe(instant('Wed Dec  1 11:27:10 2026'))
    // A whole second is the most it can tell: two readings of one second are one instant, and a second apart is not.
    expect(startFromTable('Wed Dec  9 11:27:10 2026')).toBe(startFromTable('Wed Dec  9 11:27:10 2026'))
    expect(startFromTable('Wed Dec  9 11:27:11 2026')).not.toBe(startFromTable('Wed Dec  9 11:27:10 2026'))
  })

  it('takes a table that answers in another locale as no answer at all', () => {
    // A host set to Chinese gets its month in Chinese, and that spelling parses as nothing. This is a limit of
    // the reading rather than of the fix: every ps call here asks for the C locale, so a real table answers in
    // the one spelling above. A table that answered in another one despite it has no clock to read, and no
    // gateway is told apart by one.
    expect(startFromTable('三 12月/ 9 11:27:10 2026')).toBe(null)
    expect(startFromTable('')).toBe(null)
    expect(startFromTable('Wed 25:25:25 25:25 2525')).toBe(null)
  })

  it('agrees a recorded clock with the table it was read off', () => {
    // The two are the same instant on the same unit, which is what lets a PID be told apart from a stranger that
    // came back wearing its number.
    const live = startFromTable('Wed Dec  9 11:27:10 2026')
    expect(live).not.toBe(null)
    expect(startTimesAgree(live!, live!)).toBe(true)
    // Two seconds is the drift a clock read off a table is allowed, and the moment it is out of that it is another
    // process wearing the number.
    expect(startTimesAgree(live! - 201, live!)).toBe(false)
  })
})

describe('when a recorded clock and a live one are the same instant', () => {
  it('takes a count read off the same source as exact', () => {
    // /proc's ticks do not move, and both readings come off that one count, so a reading a tick off is another
    // process wearing the same number.
    expect(startTimesAgree(1_700_000_000_000, 1_700_000_000_000, 'linux')).toBe(true)
    expect(startTimesAgree(1_700_000_000_000, 1_700_000_000_001, 'linux')).toBe(false)
    expect(startTimesAgree(1_700_000_000_000, 1_699_999_999_999, 'linux')).toBe(false)
  })

  it('allows a process table the seconds it renders', () => {
    // Everywhere else the clock comes off a table that renders whole ones, and the host's clock has moved since
    // the record was written, so a reading within two seconds is that record's and one outside it is another
    // process wearing its number.
    expect(startTimesAgree(1_700_000_000_000, 1_700_000_000_150, 'darwin')).toBe(true)
    expect(startTimesAgree(1_700_000_000_000, 1_699_999_999_850, 'darwin')).toBe(true)
    expect(startTimesAgree(1_700_000_000_000, 1_700_000_000_250, 'darwin')).toBe(false)
    expect(startTimesAgree(1_700_000_000_000, 1_699_999_999_750, 'win32')).toBe(false)
  })
})

describe('stopping the gateway of one private home', () => {
  it('signals the PID the record names once every count agrees', async () => {
    const dir = await home()
    const answer = table(dir)
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('stopped')
    expect(answer.signals).toEqual([{ pid: 4242, force: false }])
  })

  it('reads the lock when the PID record names a process that is gone', async () => {
    const dir = await home({ pid: 4242 }, { 'gateway.lock': { pid: 4343, start_time: 1_700_000_000_000 } })
    const answer = table(dir, { dead: [4242] })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('stopped')
    // The stale PID record was left alone: the one the live lock names was signalled.
    expect(answer.signals).toEqual([{ pid: 4343, force: false }])
  })

  // One home may hold two records, and the first one is not always the one to act on: a PID it names has to
  // prove out before a signal lands on it, and the second record is read while it does not.
  describe('reading the next record when the first one proves nothing', () => {
    // A home whose PID record names a process that has since died, and whose lock names the one that lives.
    const lock = { 'gateway.lock': { pid: 4343, start_time: 1_700_000_000_000 } }

    it('reads the lock when the PID came back to another process', async () => {
      const dir = await home({ pid: 4242 }, lock)
      // The number the record names now belongs to a process born a minute and a half later: not its gateway.
      const answer = table(dir, { processes: { 4242: { born: 1_700_000_090_000, command: 'python /opt/hermes/bin/hermes gateway run' }, 4343: { born: 1_700_000_000_000, command: 'python /opt/hermes/bin/hermes gateway run' } } })
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('stopped')
      expect(answer.signals).toEqual([{ pid: 4343, force: false }])
    })

    it('reads the lock when the PID record names another home', async () => {
      const dir = await home({ pid: 4242, hermes_home: '/Users/someone/.hermes' }, lock)
      const answer = table(dir)
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('stopped')
      // The record of the other home was left alone; the live lock names this home's gateway.
      expect(answer.signals).toEqual([{ pid: 4343, force: false }])
    })

    it('reads the lock when the PID is alive under a command line that is not a gateway', async () => {
      const dir = await home({ pid: 4242 }, lock)
      // The process at the number is an ACP client, not the gateway: no signal on a guess.
      const answer = table(dir, { processes: { 4242: { born: 1_700_000_000_000, command: 'node /repo/bin/hermes acp' }, 4343: { born: 1_700_000_000_000, command: 'python /opt/hermes/bin/hermes gateway run' } } })
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('stopped')
      expect(answer.signals).toEqual([{ pid: 4343, force: false }])
    })
  })

  it('says out loud which record it left aside and what was wrong with it', async () => {
    // A record that names no moment describes nothing this may act on, and one left aside in silence would read
    // as a home that runs no gateway at all.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'hermes-gateway-'))
    TEMPORARY.push(dir)
    await writeFile(path.join(dir, 'gateway.lock'), JSON.stringify({ pid: 4343, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'], hermes_home: dir }), 'utf8')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const answer = table(dir)
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
      // No moment to read, so no gateway is proved and no signal is sent.
      expect(answer.signals).toEqual([])
      expect(logged).toHaveBeenCalledTimes(1)
      expect(logged.mock.calls.map(([line]) => line).join(' ')).toContain('gateway.lock')
    } finally {
      logged.mockRestore()
    }
  })

  it('says out loud when a record names a home other than the one asking', async () => {
    const dir = await home({ pid: 4242, hermes_home: '/Users/someone/.hermes' })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const answer = table(dir)
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
      expect(answer.signals).toEqual([])
      // The other home's gateway is left to serve on its own key, and the reason is said.
      expect(logged).toHaveBeenCalledTimes(1)
      expect(logged.mock.calls.map(([line]) => line).join(' ')).toContain('4242')
    } finally {
      logged.mockRestore()
    }
  })

  it('matches a record whose home is spelled the way the path resolves to', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'hermes-gateway-'))
    TEMPORARY.push(dir)
    // A record may spell its home either way -- the path it was handed, or the one that resolved to.
    await writeFile(path.join(dir, 'gateway.pid'), JSON.stringify({ pid: 4242, start_time: 1_700_000_000_000, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'], hermes_home: await realpath(dir) }), 'utf8')
    expect(await stopPrivateGateway(dir, { ops: table(dir).ops })).toBe('stopped')
  })

  it('leaves a process alone once its start time has moved on', async () => {
    // The PID came back to another process: the number is the same, the moment it was born is not.
    const dir = await home()
    const answer = table(dir, { processes: { 4242: { born: 1_700_000_090_000, command: GATEWAY.command } } })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
    expect(answer.signals).toEqual([])
  })

  it('keeps the home once the clock that tells the PID apart has stopped answering', async () => {
    // No reading is not an exit: the process behind the PID may still be serving on the key it started with, so
    // nothing is signalled and the private home stays rather than being read as a home that runs no gateway.
    const dir = await home()
    const answer = table(dir, { clock: [null] })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('kept')
    expect(answer.signals).toEqual([])
  })

  it('keeps the home when no record in it can be told apart', async () => {
    // A home holding a PID record and a lock, both naming a process whose clock has stopped answering: the second
    // record is no better evidence than the first, so the home stays instead of being read as one that runs none.
    const dir = await home({}, { 'gateway.lock': { pid: 4242, start_time: 1_700_000_000_000, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'] } })
    const answer = table(dir, { clock: [null, null] })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('kept')
    expect(answer.signals).toEqual([])
  })

  it('keeps the home when an earlier record is another’s and a later one cannot be told apart', async () => {
    const dir = await home({ hermes_home: '/Users/someone/.hermes' }, {
      'gateway.lock': { pid: 4243, start_time: 1_700_000_000_000, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'] }
    })
    const answer = table(dir, { clock: [null] })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // gateway.pid names another home, so the stop moves on; gateway.lock is alive but its clock will not
      // answer, and that is no proof the process is gone. The home stays and nothing is signalled.
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('kept')
      expect(answer.signals).toEqual([])
    } finally {
      logged.mockRestore()
    }
  })

  it('keeps the home when the record after a dead one cannot be told apart', async () => {
    const dir = await home({}, {
      'gateway.lock': { pid: 4243, start_time: 1_700_000_000_000, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'] }
    })
    const answer = table(dir, { dead: [4242], clock: [null] })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('kept')
      expect(answer.signals).toEqual([])
    } finally {
      logged.mockRestore()
    }
  })

  it('leaves a PID that is already gone alone', async () => {
    const dir = await home()
    const answer = table(dir, { dead: [4242] })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
    expect(answer.signals).toEqual([])
  })

  it('will not signal a PID another home\'s record names', async () => {
    const dir = await home({ hermes_home: '/Users/someone/.hermes' })
    const answer = table(dir)
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
    expect(answer.signals).toEqual([])
  })

  it('will not signal a PID a record with no home names', async () => {
    const dir = await home()
    await writeFile(path.join(dir, 'gateway.pid'), JSON.stringify({ pid: 4242, start_time: 1_700_000_000_000, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'] }), 'utf8')
    const answer = table(dir)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
      // The record was set aside for naming no home, and the file it came from says so out loud rather than
      // leaving a home that reads as running no gateway.
      expect(answer.signals).toEqual([])
      const said = logged.mock.calls.map(([line]) => line).join(' ')
      expect(said).toContain('gateway.pid')
      expect(said).toContain('no home')
    } finally {
      logged.mockRestore()
    }
  })

  it('says out loud when a record names no PID to signal', async () => {
    // A record that names a moment, an argv and a home but no PID names no process: the number to signal is
    // missing, and a stop with nothing to send on is said by the file it came from.
    const dir = await home()
    await writeFile(path.join(dir, 'gateway.pid'), JSON.stringify({ start_time: 1_700_000_000_000, kind: 'hermes-gateway', argv: ['hermes', 'gateway', 'run'], hermes_home: dir }), 'utf8')
    const answer = table(dir)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
      expect(answer.signals).toEqual([])
      const said = logged.mock.calls.map(([line]) => line).join(' ')
      expect(said).toContain('gateway.pid')
      expect(said).toContain('no PID')
    } finally {
      logged.mockRestore()
    }
  })

  it('will not signal a PID whose command line is not a gateway', async () => {
    const dir = await home()
    // The process at the number is an ACP client, not a gateway: a loose reading would name it its owner.
    const answer = table(dir, { processes: { 4242: { born: GATEWAY.born, command: 'node /repo/bin/hermes acp' } } })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
    expect(answer.signals).toEqual([])
  })

  it('falls back to the argv a record wrote when the process table will not answer', async () => {
    const dir = await home({ argv: ['hermes', 'gateway', 'run'] })
    // An empty read is no answer at all: a zombie, or a process across the elevation boundary.
    const answer = table(dir, { processes: { 4242: { ...GATEWAY, command: null } } })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('stopped')
    expect(answer.signals).toEqual([{ pid: 4242, force: false }])
  })

  it('will not fall back to an argv that names no gateway', async () => {
    const dir = await home({ argv: ['hermes', 'acp'] })
    const answer = table(dir, { processes: { 4242: { ...GATEWAY, command: null } } })
    expect(await stopPrivateGateway(dir, { ops: answer.ops })).toBe('absent')
    expect(answer.signals).toEqual([])
  })

  it('keeps the home when the clock stops answering after the first signal', async () => {
    const dir = await home()
    const answer = table(dir, { yields: false, clock: [1_700_000_000_000, null] })
    expect(await stopPrivateGateway(dir, { ops: answer.ops, termGraceMs: 20, pollMs: 1 })).toBe('kept')
    // Nothing was forced: a second signal on a PID this can no longer tell apart lands on a guess.
    expect(answer.signals).toEqual([{ pid: 4242, force: false }])
  })

  it('waits out the first signal before forcing, and keeps the home when the process will not come down', async () => {
    const dir = await home()
    const answer = table(dir, { yields: false })
    expect(await stopPrivateGateway(dir, { ops: answer.ops, termGraceMs: 20, pollMs: 1 })).toBe('kept')
    expect(answer.signals).toEqual([{ pid: 4242, force: false }, { pid: 4242, force: true }])
  })

  it('takes the process as gone once the second signal lands and it does not come back', async () => {
    const dir = await home()
    const answer = table(dir, { yields: 'force' })
    expect(await stopPrivateGateway(dir, { ops: answer.ops, termGraceMs: 20, pollMs: 1 })).toBe('stopped')
    expect(answer.signals.map((signal) => signal.force)).toEqual([false, true])
  })

  it('stops waiting on a PID that comes back to another process between the signals', async () => {
    const dir = await home()
    // The number came back a minute and a half later to another process: far outside any reading's rounding, so
    // what the second signal would land on is not the process this stop came for.
    const answer = table(dir, { yields: false, clock: [1_700_000_000_000, 1_700_000_090_000] })
    expect(await stopPrivateGateway(dir, { ops: answer.ops, termGraceMs: 20, pollMs: 1 })).toBe('stopped')
    // The PID was reused under the first signal, so the second one was never sent.
    expect(answer.signals).toEqual([{ pid: 4242, force: false }])
  })

  it('leaves a home with no record at all to be the conversation\'s own', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'hermes-gateway-'))
    TEMPORARY.push(dir)
    expect(await stopPrivateGateway(dir, { ops: table(dir).ops })).toBe('absent')
  })
})
