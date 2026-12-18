import { describe, expect, it } from 'vitest'
import { antumiToolsOff, managementToolsOff, MANAGEMENT_TOOL_GROUPS } from './antumi-tool-groups'
import { MANAGEMENT_TOOLS } from './mcp-management'

describe('Antumi tool groups', () => {
  it('cover every management tool exactly once', () => {
    const named = [...managementToolsOff(MANAGEMENT_TOOL_GROUPS)].sort()
    expect(named).toEqual(Object.values(MANAGEMENT_TOOLS).sort())
  })

  it('leave out only the management tools of the kinds turned off', () => {
    const off = managementToolsOff(antumiToolsOff({ routines: true, schedules: true }))
    expect(off.has(MANAGEMENT_TOOLS.routineCreate)).toBe(false)
    expect(off.has(MANAGEMENT_TOOLS.scheduleList)).toBe(false)
    expect(off.has(MANAGEMENT_TOOLS.profileCreate)).toBe(true)
    expect(off.has(MANAGEMENT_TOOLS.skillInstall)).toBe(true)
  })
})
