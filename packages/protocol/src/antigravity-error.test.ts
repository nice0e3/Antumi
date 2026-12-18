import { describe, expect, it } from 'vitest'
import { antigravityProviderError, antigravityToolFailureError } from './antigravity-error'

describe('antigravityProviderError', () => {
  it('explains a trailing trajectory error while keeping preceding text', () => {
    expect(antigravityProviderError('先读取图片。\n\nAgent execution error: trajectory converted to zero chat messages', 'zh-CN', 'managed-acp')).toMatchObject({
      code: 'trajectory_empty',
      rest: '先读取图片。',
      summary: 'Antigravity 会话轨迹损坏，这一轮没有完成'
    })
  })

  it('explains a standalone model output error in Chinese and English', () => {
    const line = 'Error: model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again'
    expect(antigravityProviderError(line, 'zh-CN', 'managed-acp')).toMatchObject({
      code: 'model_output_empty',
      rest: '',
      summary: 'Antigravity 返回了空结果，这一轮没有完成'
    })
    expect(antigravityProviderError(line, 'en', 'managed-acp')?.detail).toContain('Settings → External agents')
    expect(antigravityProviderError(line, 'en', 'agy-cli')?.detail).not.toContain('agy native ACP')
    expect(antigravityProviderError(line, 'en', 'agy-cli')?.detail).not.toContain('1.5.10')
  })

  it('leaves ordinary replies and quoted discussion alone', () => {
    expect(antigravityProviderError('已完成构建并提交。')).toBeNull()
    expect(antigravityProviderError('You hit `model output error: model output must contain either output text or tool calls` when reading PNGs.')).toBeNull()
  })
})

describe('antigravityToolFailureError', () => {
  it('detects harness-wrapped empty output and trajectory failures on tool updates', () => {
    const emptyOutput = 'Model produced invalid output. ("model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again")'
    expect(antigravityToolFailureError(emptyOutput, 'zh-CN', 'managed-acp')).toMatchObject({
      code: 'model_output_empty',
      summary: 'Antigravity 返回了空结果，这一轮没有完成'
    })
    expect(antigravityToolFailureError(emptyOutput, 'zh-CN', 'managed-acp')?.detail).toContain('agy 原生 ACP')

    const zeroMessages = 'Agent execution terminated due to error. ("agent executor error: trajectory converted to zero chat messages")'
    expect(antigravityToolFailureError(zeroMessages, 'en', 'managed-acp')).toMatchObject({
      code: 'trajectory_empty',
      summary: 'Antigravity lost the conversation trajectory; the turn did not complete'
    })
  })

  it('ignores normal tool failures and structured command outputs', () => {
    expect(antigravityToolFailureError({ combinedOutput: 'Model produced invalid output. ("model output error: model output must contain either output text or tool calls")', exitCode: 1 })).toBeNull()
    expect(antigravityToolFailureError('Access to path "/tmp/file" is denied.')).toBeNull()
    expect(antigravityToolFailureError(null)).toBeNull()
  })
})
