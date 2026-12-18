import { describe, expect, it } from 'vitest'
import { mcpCommand } from './mcp-command'

describe('mcpCommand', () => {
  it('starts the MCP server with small Node thread pools', () => {
    const server = mcpCommand('--home', '/home/u', '--conversation', 'c1')
    expect(server.command).toBe(process.execPath)
    expect(server.args.slice(0, 2)).toEqual(['--v8-pool-size=1', '--disable-sigusr1'])
    expect(server.args.slice(-4)).toEqual(['--home', '/home/u', '--conversation', 'c1'])
    expect(server.env).toEqual({ UV_THREADPOOL_SIZE: '2' })
  })
})
