import type { UiLocale } from './localization'

// Antigravity's harness can abort with an empty model output or empty trajectory error and still
// end the ACP prompt with stopReason: "end_turn".
const TRAJECTORY_EMPTY_LINE = /(?:^|\n)[ \t]*(?:Agent execution error:|Error:\s*agent executor error:|Agent execution terminated due to error\.\s*\("agent executor error:)\s*trajectory converted to zero chat messages[^\n]*[ \t]*$/i
const MODEL_OUTPUT_EMPTY_LINE = /(?:^|\n)[ \t]*(?:Error:\s*model output error:|Model produced invalid output\.\s*\("model output error:)\s*model output must contain either output text or tool calls[^\n]*[ \t]*$/i

// Harness-wrapped failure strings emitted on failed tool_call_update frames. Matching the wrapper
// prefix ensures normal command stdout/stderr mentioning these words is never misclassified.
const TOOL_MODEL_OUTPUT_EMPTY = /^Model produced invalid output\.\s*\("model output error:\s*model output must contain either output text or tool calls\b/i
const TOOL_TRAJECTORY_EMPTY = /^Agent execution terminated due to error\.\s*\("agent executor error:\s*trajectory converted to zero chat messages\b/i

export type AntigravityRuntimeErrorCode = 'model_output_empty' | 'trajectory_empty'
export type AntigravityRuntimeErrorBackend = 'managed-acp' | 'agy-cli'
export type AntigravityRuntimeError = { code: AntigravityRuntimeErrorCode; rest: string; summary: string; detail: string }
export type AntigravityToolRuntimeError = Omit<AntigravityRuntimeError, 'rest'>

type Copy = { summary: string; detail: string }

const ZH_COPY: Record<AntigravityRuntimeErrorCode, { managed: Copy; default: Copy }> = {
  model_output_empty: {
    managed: {
      summary: 'Antigravity 返回了空结果，这一轮没有完成',
      detail: 'Antigravity 独立 ACP Server 触发了空模型输出错误（model output error），本轮结果可能不完整或上下文已丢失。建议在「设置 → 外部智能体」中切换到 agy 原生 ACP，或新开会话后重试。'
    },
    default: {
      summary: 'Antigravity 返回了空结果，这一轮没有完成',
      detail: 'Antigravity 触发了空模型输出错误（model output error），本轮结果可能不完整。请重试；若频繁出现，可升级 agy CLI 后新开会话。'
    }
  },
  trajectory_empty: {
    managed: {
      summary: 'Antigravity 会话轨迹损坏，这一轮没有完成',
      detail: 'Antigravity 独立 ACP Server 在组装上下文时出错（trajectory converted to zero chat messages）。建议在「设置 → 外部智能体」中切换到 agy 原生 ACP，并新开会话后重试。'
    },
    default: {
      summary: 'Antigravity 会话轨迹损坏，这一轮没有完成',
      detail: 'Antigravity 在组装上下文时出错（trajectory converted to zero chat messages）。请新开会话重试；若频繁出现，可升级 agy CLI。'
    }
  }
}

const EN_COPY: Record<AntigravityRuntimeErrorCode, { managed: Copy; default: Copy }> = {
  model_output_empty: {
    managed: {
      summary: 'Antigravity returned an empty response; the turn did not complete',
      detail: 'Antigravity Standalone ACP Server hit an empty model output error (model output error); this turn may be incomplete or context may have been lost. Switch to agy native ACP in Settings → External agents, or start a new conversation and retry.'
    },
    default: {
      summary: 'Antigravity returned an empty response; the turn did not complete',
      detail: 'Antigravity hit an empty model output error (model output error); this turn may be incomplete. Retry, or if this recurs, upgrade agy CLI and start a new conversation.'
    }
  },
  trajectory_empty: {
    managed: {
      summary: 'Antigravity lost the conversation trajectory; the turn did not complete',
      detail: 'Antigravity Standalone ACP Server failed while building the conversation trajectory (trajectory converted to zero chat messages). Switch to agy native ACP in Settings → External agents, and start a new conversation.'
    },
    default: {
      summary: 'Antigravity lost the conversation trajectory; the turn did not complete',
      detail: 'Antigravity failed while building the conversation trajectory (trajectory converted to zero chat messages). Start a new conversation and retry; if this recurs, upgrade agy CLI.'
    }
  }
}

function copyOf(code: AntigravityRuntimeErrorCode, locale: UiLocale, backend?: AntigravityRuntimeErrorBackend): Copy {
  const table = locale === 'en' ? EN_COPY : ZH_COPY
  return backend === 'managed-acp' ? table[code].managed : table[code].default
}

export function antigravityProviderError(
  text: string,
  locale: UiLocale = 'zh-CN',
  backend?: AntigravityRuntimeErrorBackend
): AntigravityRuntimeError | null {
  const trajectory = TRAJECTORY_EMPTY_LINE.exec(text)
  if (trajectory) return { code: 'trajectory_empty', rest: text.slice(0, trajectory.index).trimEnd(), ...copyOf('trajectory_empty', locale, backend) }
  const emptyOutput = MODEL_OUTPUT_EMPTY_LINE.exec(text)
  if (emptyOutput) return { code: 'model_output_empty', rest: text.slice(0, emptyOutput.index).trimEnd(), ...copyOf('model_output_empty', locale, backend) }
  return null
}

export function antigravityToolFailureError(
  rawOutput: unknown,
  locale: UiLocale = 'zh-CN',
  backend?: AntigravityRuntimeErrorBackend
): AntigravityToolRuntimeError | null {
  if (typeof rawOutput !== 'string') return null
  const trimmed = rawOutput.trim()
  if (TOOL_MODEL_OUTPUT_EMPTY.test(trimmed)) return { code: 'model_output_empty', ...copyOf('model_output_empty', locale, backend) }
  if (TOOL_TRAJECTORY_EMPTY.test(trimmed)) return { code: 'trajectory_empty', ...copyOf('trajectory_empty', locale, backend) }
  return null
}
