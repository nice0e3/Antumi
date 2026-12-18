import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ChatItem } from '@antumi/protocol'
import { catalogOf } from '../../chat-catalog'
import type { ChatStageOptions } from '../../chat-driver'
import { AcpDriver } from '../acp/acp-driver'
import { workbuddyDialect, workbuddyPromptError, workbuddyUsageLimit, creditRate } from './workbuddy-dialect'

const Frame = z.looseObject({ id: z.union([z.string(), z.number()]).optional(), method: z.string().optional(), params: z.unknown().optional(), result: z.unknown().optional() })
const Record = z.object({ dir: z.enum(['in', 'out']), at: z.number(), frame: Frame })
const recording = readFileSync(new URL('./fixtures/workbuddy-session.jsonl', import.meta.url), 'utf8').trim().split('\n').map((line) => Record.parse(JSON.parse(line)))
const initResult = recording.find((record) => record.dir === 'in' && record.frame.id === 'workbuddy-init')!.frame.result
const sessionResult = recording.find((record) => record.dir === 'in' && record.frame.id === 'workbuddy-session')!.frame.result
const options: ChatStageOptions = { cwd: '/work', extraDirs: [], resume: null }
const receive = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'in', at: 10, frame })
const send = (driver: AcpDriver, frame: unknown) => driver.apply({ dir: 'out', at: 5, frame })
const due = (driver: AcpDriver) => { const frames = driver.due(); frames.forEach((frame) => send(driver, frame)); return frames.map((frame) => Frame.parse(frame)) }
const items = <K extends ChatItem['kind']>(driver: AcpDriver, kind: K) => driver.items.list().filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

describe('WorkBuddy on the published CodeBuddy CLI', () => {
  it('opens its session in the seven CodeBuddy modes and lists each model with its credit multiplier, window and reasoning levels', () => {
    const driver = new AcpDriver(workbuddyDialect, 'stage', options)
    recording.forEach((record) => driver.apply(record))
    expect(driver.failure()).toBeNull()
    const state = items(driver, 'state').at(-1)!
    expect(state).toMatchObject({ permissionMode: 'ask', permissionModes: ['ask', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypass', 'fullAccess'], model: 'hy4-preview', effort: 'enabled' })
    // The multiplier the CLI states for each model, the most it takes at once, and its reasoning levels:
    // the active model follows live thought_level while other models come from _meta.effortOptions.
    expect(state.models.map((model) => [model.id, model.costRate, model.contextWindow, model.efforts])).toEqual([
      ['hy4-preview', 'x0.29', 1_000_000, ['high', 'enabled']],
      ['hy3', 'x0.00', 192_000, ['low', 'medium', 'high', 'xhigh']],
      ['deepseek-v4.1-flash', 'x0.03', 1_000_000, ['low', 'medium', 'high', 'xhigh']],
      ['glm-5.3', 'x0.79', 1_000_000, ['low', 'medium', 'high', 'xhigh']],
      ['kimi-k3-2', 'x1.62', 1_000_000, ['low', 'medium', 'high', 'xhigh']]
    ])
    // Offline catalog consumers (e.g. squad member and profile pickers) read catalogOf(items).
    expect(catalogOf(driver.items.list())?.models.map((model) => [model.id, model.efforts])).toEqual([
      ['hy4-preview', ['high', 'enabled']],
      ['hy3', ['low', 'medium', 'high', 'xhigh']],
      ['deepseek-v4.1-flash', ['low', 'medium', 'high', 'xhigh']],
      ['glm-5.3', ['low', 'medium', 'high', 'xhigh']],
      ['kimi-k3-2', ['low', 'medium', 'high', 'xhigh']]
    ])
  })

  it('starts on a non-default model and effort while keeping model metadata across config-only updates', () => {
    const driver = new AcpDriver(workbuddyDialect, 'stage', { ...options, preferred: { model: 'hy3', effort: 'xhigh' } })
    due(driver)
    receive(driver, { jsonrpc: '2.0', id: 'workbuddy-init', result: initResult })
    due(driver)
    receive(driver, { jsonrpc: '2.0', id: 'workbuddy-session', result: sessionResult })

    const [modelSwitch] = due(driver)
    expect(modelSwitch).toMatchObject({ method: 'session/set_config_option', params: { sessionId: 'workbuddy-session', configId: 'model', value: 'hy3' } })
    const modelOptions = [
      { value: 'hy4-preview', name: 'Hy4 preview', description: 'x0.29 credits' },
      { value: 'hy3', name: 'Hy3', description: 'x0.00 credits' },
      { value: 'deepseek-v4.1-flash', name: 'Deepseek-V4.1-Flash', description: 'x0.03 credits' },
      { value: 'glm-5.3', name: 'GLM-5.3', description: 'x0.79 credits' },
      { value: 'kimi-k3-2', name: 'Kimi-K3', description: 'x1.62 credits' }
    ]
    const hy3Thought = (currentValue: string) => ({
      type: 'select', id: 'thought_level', name: 'Deep Thinking', category: 'thought_level', currentValue,
      options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }, { value: 'xhigh', name: 'X-High' }, { value: 'enabled', name: 'On (default)' }]
    })
    // Replies to session/set_config_option only carry configOptions without models.availableModels._meta.
    receive(driver, {
      jsonrpc: '2.0', id: modelSwitch!.id,
      result: { configOptions: [{ type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'hy3', options: modelOptions }, hy3Thought('enabled')] }
    })

    const [effortSwitch] = due(driver)
    expect(effortSwitch).toMatchObject({ method: 'session/set_config_option', params: { sessionId: 'workbuddy-session', configId: 'thought_level', value: 'xhigh' } })
    receive(driver, {
      jsonrpc: '2.0', id: effortSwitch!.id,
      result: { configOptions: [{ type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'hy3', options: modelOptions }, hy3Thought('xhigh')] }
    })

    expect(driver.ready()).toBe(true)
    const state = items(driver, 'state').at(-1)!
    expect(state).toMatchObject({ model: 'hy3', effort: 'xhigh' })
    expect(state.models.map((model) => [model.id, model.costRate, model.contextWindow, model.efforts])).toEqual([
      ['hy4-preview', 'x0.29', 1_000_000, ['high', 'enabled']],
      ['hy3', 'x0.00', 192_000, ['low', 'medium', 'high', 'xhigh', 'enabled']],
      ['deepseek-v4.1-flash', 'x0.03', 1_000_000, ['low', 'medium', 'high', 'xhigh']],
      ['glm-5.3', 'x0.79', 1_000_000, ['low', 'medium', 'high', 'xhigh']],
      ['kimi-k3-2', 'x1.62', 1_000_000, ['low', 'medium', 'high', 'xhigh']]
    ])
  })

  it('ignores missing or malformed _meta.effortOptions without losing credits or context window', () => {
    expect(workbuddyDialect.modelMeta?.(null)).toEqual({ costRate: null, contextWindow: null })
    expect(workbuddyDialect.modelMeta?.({ credits: 'x0.29 credits', maxInputTokens: 1_000_000 })).toEqual({ costRate: 'x0.29', contextWindow: 1_000_000 })
    expect(workbuddyDialect.modelMeta?.({ credits: 'x0.29 credits', maxInputTokens: 1_000_000, effortOptions: 'high' })).toEqual({ costRate: 'x0.29', contextWindow: 1_000_000 })
    expect(workbuddyDialect.modelMeta?.({ credits: 'x0.29 credits', maxInputTokens: 1_000_000, effortOptions: [] })).toEqual({ costRate: 'x0.29', contextWindow: 1_000_000, efforts: [] })
    expect(workbuddyDialect.modelMeta?.({ credits: 'x0.29 credits', maxInputTokens: 1_000_000, effortOptions: [{ name: 'NoValue' }] })).toEqual({ costRate: 'x0.29', contextWindow: 1_000_000 })
    expect(workbuddyDialect.modelMeta?.({ credits: 'x0.29 credits', maxInputTokens: 1.5, effortOptions: [{ value: 'low' }, { value: '' }, { name: 'Bad' }, { value: 'low' }, { value: 'high' }] })).toEqual({ costRate: 'x0.29', contextWindow: null, efforts: ['low', 'high'] })
  })

  it('ends a turn stopped by the account running out of credits as a usage limit, which core moves off to another account', () => {
    const driver = new AcpDriver(workbuddyDialect, 'stage', options)
    recording.forEach((record) => driver.apply(record))
    const stop = (message: string, data?: unknown) => {
      const next = new AcpDriver(workbuddyDialect, 'stage', options)
      recording.forEach((record) => next.apply(record))
      const prompt = next.send('go')
      next.apply({ dir: 'out', at: 5, frame: prompt.logged })
      next.apply({ dir: 'in', at: 6, frame: { jsonrpc: '2.0', id: (prompt.logged as { id: string }).id, error: { code: -32603, message, ...(data === undefined ? {} : { data }) } } })
      return next
    }
    const spent = stop('Quota exceeded: credit exhausted')
    expect(items(spent, 'turn').at(-1)).toMatchObject({ state: 'failed' })
    expect(items(spent, 'usageLimit')).toMatchObject([{ status: 'waiting', resetsAt: null, message: expect.stringContaining('credit exhausted') }])
    const chinese = stop('额度已用尽，请前往控制台充值')
    expect(items(chinese, 'usageLimit')).toHaveLength(1)
    const frequency = 'Quota exceeded: 429\n您的使用量已超出频率限制，将在 2026-12-12 23:21:25 UTC+8 重置，您也可以切换其他模型继续使用。'
    expect(items(stop(frequency), 'usageLimit')).toMatchObject([{
      rateLimited: true, resetsAt: Date.parse('2026-12-12T15:21:25Z'), message: expect.stringContaining(frequency)
    }])
    expect(workbuddyUsageLimit('Quota exceeded: 429. Rate limit reached.')).toEqual({ rateLimited: true, resetsAt: null })
    // The CLI's error as it sends it (-32003, its data the service's code): 14018 is the account out of credits, whatever the words.
    const coded = stop('Quota exceeded: 您的积分已用完', { details: '您的积分已用完', code: 14018, category: 'quota' })
    expect(items(coded, 'turn').at(-1)).toMatchObject({ state: 'failed', error: 'Quota exceeded: 您的积分已用完：您的积分已用完（错误码 14018）' })
    expect(items(coded, 'usageLimit')).toHaveLength(1)
    expect(items(coded, 'usageLimit')[0]?.rateLimited).toBeFalsy()
    // The CLI says "Quota exceeded" before other failures too (14003 is its own code for too many requests): with no word of a rate
    // limit or of spent credits, a plain failure.
    for (const [message, data] of [['Too many requests, please retry later', undefined], ['model overloaded', undefined],
      ['Quota exceeded: Too many requests', { details: 'Too many requests', code: 14003, category: 'quota' }]] as const) {
      const failed = stop(message, data)
      expect(items(failed, 'turn').at(-1)).toMatchObject({ state: 'failed' })
      expect(items(failed, 'usageLimit'), message).toHaveLength(0)
    }
  })

  it('reads a credit multiplier from its words and nothing else', () => {
    expect(creditRate('x0.29 credits')).toBe('x0.29')
    expect(creditRate('x1.62 credits')).toBe('x1.62')
    expect(creditRate('x0.00 credits')).toBe('x0.00')
    expect(creditRate('x2 credits')).toBe('x2')
    expect(creditRate('')).toBeNull()
    expect(creditRate(null)).toBeNull()
    expect(creditRate('Fast and cheap')).toBeNull()
    // Only the multiplier in the CLI's own words: a version, a size or a price with an x in it is not one.
    expect(creditRate('Hy3 x0.29 credits per turn')).toBeNull()
    expect(creditRate('max4x faster')).toBeNull()
    expect(creditRate('x0.29')).toBeNull()
  })

  it('takes a turn as out of credits only on WorkBuddy’s own word for it', () => {
    // Only WorkBuddy's own word that the account's credits are spent: its words, in either language, or its code 14018, said by
    // promptError or in a reply's own JSON.
    for (const message of ['Quota exceeded: credit exhausted', 'Credits exhausted, please top up', '额度已用尽', '额度用尽', 'Quota exceeded: x（错误码 14018）',
      '{"code":14018,"msg":"insufficient"}', "{'code': '14018'}"]) {
      expect(workbuddyUsageLimit(message), message).toEqual({ resetsAt: null })
    }
    // A rate limit or overload lifts in seconds, and the CLI puts "Quota exceeded" before those too. A model upstream's own quota
    // (insufficient_quota and the like) is not the account's credits. Another code that only begins with 14018 is another error.
    for (const message of ['Too many requests', 'Quota exceeded: Too many requests', 'rate limit exceeded, retry later', 'model overloaded', 'capacity exceeded', '请求限流',
      'network error', 'quota for this tool call', 'quota exhausted', 'insufficient_quota', 'You exceeded your current quota, please check your plan',
      'Your credit balance is too low to access the API', 'billing_hard_limit_reached', '额度不足', 'x（错误码 140185）', '{"code":140185}', '{"code":14018.5}']) {
      expect(workbuddyUsageLimit(message), message).toBeNull()
    }
  })

  it('matches the code 14018 as a whole value only, as the CLI’s codes are integers', () => {
    // The CLI (WorkBuddy 5.11.3's codebuddy-lite-wb) keeps them as an integer enum, UsageLimitUserExhausted = 14018.
    for (const message of ['{"code": 14018}', '{"code":"14018"}', '{"msg":"x","code":14018}', 'x（错误码 14018）', '错误码 14018，请充值']) {
      expect(workbuddyUsageLimit(message), message).toEqual({ resetsAt: null })
    }
    for (const message of ['{"code":"14018abc"}', '{"code":14018abc}', "{'code':'14018x'}", '{"code":"14018 1"}', 'x（错误码 14018abc）', 'x（错误码 14018_1）']) {
      expect(workbuddyUsageLimit(message), message).toBeNull()
    }
  })

  it('says the service’s code for a failed prompt beside its words, once', () => {
    expect(workbuddyPromptError('Credits exhausted', { message: 'Quota exceeded: Credits exhausted', data: { details: 'Credits exhausted', code: 14018 } }))
      .toBe('Quota exceeded: Credits exhausted：Credits exhausted（错误码 14018）')
    expect(workbuddyPromptError(null, { message: 'Quota exceeded: x', data: { code: '14018' } })).toBe('Quota exceeded: x（错误码 14018）')
    expect(workbuddyPromptError(null, { message: 'x（错误码 14018）', data: { code: 14018 } })).toBe('x（错误码 14018）')
    // No code, or not one of the service's (an HTTP status, a word), leaves the words as they were.
    for (const data of [undefined, {}, { code: 429 }, { code: 'ECONNRESET' }, { code: 1.5e3 + 0.5 }]) {
      expect(workbuddyPromptError('detail', { message: 'Internal error', data }), JSON.stringify(data)).toBe('Internal error：detail')
    }
  })
})
