import { describe, expect, it } from 'vitest'
import { STEP_PROGRESS_TOOL } from '@antumi/protocol'
import { antumiReadTools } from './agent-command'
import { checkPreviewFile, createMcpHandler, needsStepChecklist } from './mcp-server'
import { stepProgressTools } from './mcp-step-progress-tools'
import { unattendedAnswer } from './unattended-answer'

const frame = (method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })

describe('step_progress MCP tool', () => {
  it('offers step_progress only to agents whose descriptor declares mcpStepChecklist and outside group chats', () => {
    expect(needsStepChecklist({ agent: 'claude' })).toBe(true)
    expect(needsStepChecklist({ agent: 'claude', discussion: false })).toBe(true)
    expect(needsStepChecklist({ agent: 'claude', discussion: true })).toBe(false)
    expect(needsStepChecklist({ agent: 'codex' })).toBe(false)
    expect(needsStepChecklist({ agent: 'cursor' })).toBe(false)
    expect(needsStepChecklist(null)).toBe(false)
    expect(antumiReadTools(true)).not.toContain(STEP_PROGRESS_TOOL)
    expect(antumiReadTools(false)).not.toContain(STEP_PROGRESS_TOOL)
    expect(antumiReadTools(true, true)).toContain(STEP_PROGRESS_TOOL)
    expect(antumiReadTools(false, true)).toContain(STEP_PROGRESS_TOOL)
    expect(unattendedAnswer({
      id: 'a:1',
      stageId: 's',
      revision: 1,
      at: 1,
      kind: 'approval',
      requestId: '1',
      tool: 'mcp__antumi__step_progress',
      title: '',
      detail: null,
      toolItemId: null,
      decisions: ['allow', 'deny'],
      resolution: null
    }, 'acceptEdits', 'only')).toEqual({ decision: 'allow' })
  })

  it('stays available in planOnly mode and validates step payloads', async () => {
    const server = createMcpHandler({
      preview: checkPreviewFile,
      planOnly: true,
      stepProgress: stepProgressTools()
    })
    const listed = await server(frame('tools/list'))
    expect(listed?.result).toMatchObject({
      tools: expect.arrayContaining([
        expect.objectContaining({
          name: STEP_PROGRESS_TOOL,
          annotations: expect.objectContaining({ readOnlyHint: true })
        })
      ])
    })

    const updated = await server(frame('tools/call', {
      name: STEP_PROGRESS_TOOL,
      arguments: {
        steps: [
          { content: '扫描磁盘目录', status: 'completed' },
          { content: '清理过期缓存', status: 'in_progress', activeForm: '正在清理过期缓存' },
          { content: '汇总释放空间', status: 'pending' }
        ]
      }
    }))
    expect(updated?.result).toEqual({
      isError: false,
      content: [{ type: 'text', text: '已更新步骤进度清单（已完成 1/3；进行中：正在清理过期缓存）。' }]
    })

    const finished = await server(frame('tools/call', {
      name: STEP_PROGRESS_TOOL,
      arguments: {
        steps: [
          { content: '扫描磁盘目录', status: 'completed' },
          { content: '清理过期缓存', status: 'completed' },
          { content: '汇总释放空间', status: 'completed' }
        ]
      }
    }))
    expect(finished?.result).toEqual({
      isError: false,
      content: [{ type: 'text', text: '已更新步骤进度清单（已完成 3/3；全部步骤已完成）。' }]
    })

    const cleared = await server(frame('tools/call', { name: STEP_PROGRESS_TOOL, arguments: { steps: [] } }))
    expect(cleared?.result).toEqual({
      isError: false,
      content: [{ type: 'text', text: '已清空当前步骤进度清单。' }]
    })

    const invalid = await server(frame('tools/call', {
      name: STEP_PROGRESS_TOOL,
      arguments: { steps: [{ content: '', status: 'unknown' }] }
    }))
    expect(invalid?.result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringContaining('参数不对') }]
    })
  })
})
