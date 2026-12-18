import { describe, expect, it } from 'vitest'
import { antumiToolsOff } from '@antumi/protocol'
import { antumiChatMcpServer } from './antumi-mcp-server'

describe('antumiChatMcpServer', () => {
  it('names the groups of tools the user turned off, and none when every group is on', () => {
    const off = antumiChatMcpServer('/home', 'chat', { off: antumiToolsOff({ browser: false }) })
    expect(off.args.slice(-2)).toEqual(['--off', 'browser,profiles,squads,schedules,routines,skills,chatCommands'])
    const all = antumiChatMcpServer('/home', 'chat', { off: antumiToolsOff({ profiles: true, squads: true, schedules: true, routines: true, skills: true, chatCommands: true }) })
    expect(all.args).not.toContain('--off')
  })
})
