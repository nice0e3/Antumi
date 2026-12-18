import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProviderModel } from '@antumi/protocol'
import { codexProviderCatalog, prepareCodexProviderCatalog } from './codex-model-catalog'

const model = (id: string, more: Partial<ProviderModel> = {}): ProviderModel => ({ id, label: null, contextWindow: null, maxOutput: null, efforts: [], ...more })

// The shape `codex debug models --bundled` prints, with a template closer to code-mode-only so the
// selector is exercised, and an unknown future field that must survive.
const bundled = {
  models: [
    {
      slug: 'fast-coder',
      visibility: 'list',
      tool_mode: 'code_mode_only',
      use_responses_lite: true,
      multi_agent_version: 'v2',
      priority: 3,
      context_window: 272_000,
      max_context_window: 272_000,
      apply_patch_tool_type: 'freeform',
      model_messages: { instructions_template: 'CODE MODE PROMPT' },
      future_required_field: 'kept'
    },
    {
      slug: 'plain-coder',
      display_name: 'Plain Coder',
      description: 'bundled',
      visibility: 'list',
      tool_mode: null,
      use_responses_lite: false,
      multi_agent_version: null,
      priority: 7,
      context_window: 272_000,
      max_context_window: 272_000,
      default_reasoning_level: 'medium',
      supported_reasoning_levels: [{ effort: 'medium', description: 'Medium' }],
      apply_patch_tool_type: 'freeform',
      base_instructions: 'PLAIN PROMPT',
      model_messages: { instructions_template: 'PLAIN PROMPT' },
      future_required_field: 'kept'
    }
  ]
}

const parsed = (text: string | null): { models: Record<string, unknown>[] } => JSON.parse(text ?? '{"models":[]}')

let root: string | null = null
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = null
})

describe('Codex provider model catalog', () => {
  it('adds a provider model Codex does not know, shaped like a bundled one with its own window and efforts', () => {
    const catalog = parsed(codexProviderCatalog({ models: [
      model('deepseek-v4.1-flash', { label: 'DeepSeek V4.1 Flash', contextWindow: 1_000_000, efforts: ['low', 'high', 'max'] }),
      model('no-window')
    ] }, bundled))
    expect(catalog.models.map((entry) => entry.slug)).toEqual(['fast-coder', 'plain-coder', 'deepseek-v4.1-flash'])
    const added = catalog.models[2]
    expect(added).toMatchObject({
      slug: 'deepseek-v4.1-flash', display_name: 'DeepSeek V4.1 Flash', description: null, context_window: 1_000_000, max_context_window: 1_000_000,
      default_reasoning_level: 'low', supported_reasoning_levels: [
        { effort: 'low', description: 'low' }, { effort: 'high', description: 'high' }, { effort: 'max', description: 'max' }
      ],
      model_messages: { instructions_template: 'PLAIN PROMPT' }, apply_patch_tool_type: null,
      visibility: 'list', tool_mode: null, use_responses_lite: false, future_required_field: 'kept', priority: 8
    })
    // Fields the installed Codex does not print are not invented, and the prompt is not carried twice.
    expect(added).not.toHaveProperty('guardian')
    expect(added).not.toHaveProperty('truncation_policy')
    expect(added).not.toHaveProperty('base_instructions')
  })

  it('keeps a model Codex already knows as it is, with the provider window where one is set', () => {
    const catalog = parsed(codexProviderCatalog({ models: [
      model('plain-coder', { contextWindow: 400_000 }),
      model('fast-coder'),
      model('deepseek', { contextWindow: 1_000_000 })
    ] }, bundled))
    expect(catalog.models[0]).toEqual(bundled.models[0])
    expect(catalog.models[1]).toEqual({ ...bundled.models[1], context_window: 400_000, max_context_window: 400_000 })
    expect(catalog.models).toHaveLength(3)
  })

  it('declares Fast on bundled and aliased provider models even without a window override', () => {
    const catalog = parsed(codexProviderCatalog({ models: [
      model('plain-coder', { fast: true }), model('alias', { fast: true })
    ] }, bundled))
    expect(catalog.models[0]).toEqual(bundled.models[0])
    expect(catalog.models[1]).toMatchObject({ slug: 'plain-coder', service_tiers: [{ id: 'priority' }] })
    expect(catalog.models[2]).toMatchObject({ slug: 'alias', service_tiers: [{ id: 'priority' }], context_window: 272_000 })
  })

  it('leaves Codex its own catalog where no model names a window or the bundled list is unusable', () => {
    expect(codexProviderCatalog({ models: [model('plain')] }, bundled)).toBeNull()
    const windowed = { models: [model('m', { contextWindow: 1_000_000 })] }
    expect(codexProviderCatalog(windowed, { models: [{ slug: 'x' }] })).toBeNull()
    expect(codexProviderCatalog(windowed, { models: [{ model_messages: { instructions_template: 'P' } }] })).toBeNull()
    expect(codexProviderCatalog(windowed, null)).toBeNull()
  })

  it('writes the catalog privately in the stage folder and names it in the launch', async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codex-catalog-'))
    const stage = { sessionsRoot: root, conversationId: 'conversation', stageId: 'stage' }
    const seen: string[][] = []
    const prepared = await prepareCodexProviderCatalog(stage, { models: [model('m', { contextWindow: 1_000_000 })] }, {
      command: '/fake/codex',
      run: async (command, args) => { seen.push([command, ...args]); return JSON.stringify(bundled) }
    })
    expect(seen).toEqual([['/fake/codex', 'debug', 'models', '--bundled']])
    const file = path.join(root, 'conversation', 'launch', 'stage', 'codex-models.json')
    expect(prepared.args).toEqual(['-c', `model_catalog_json=${JSON.stringify(file)}`])
    expect(parsed(readFileSync(file, 'utf8')).models[2]).toMatchObject({ slug: 'm', context_window: 1_000_000 })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('reads the bundled list once per installed CLI file', async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codex-catalog-'))
    const cli = path.join(root, 'codex')
    writeFileSync(cli, 'v1')
    let runs = 0
    const run = async () => { runs += 1; return JSON.stringify(bundled) }
    const provider = { models: [model('m', { contextWindow: 1_000_000 })] }
    const stage = (stageId: string) => ({ sessionsRoot: root ?? '', conversationId: 'conversation', stageId })
    await prepareCodexProviderCatalog(stage('a'), provider, { command: cli, run })
    await prepareCodexProviderCatalog(stage('b'), provider, { command: cli, run })
    expect(runs).toBe(1)
    writeFileSync(cli, 'v2, updated')
    await prepareCodexProviderCatalog(stage('c'), provider, { command: cli, run })
    expect(runs).toBe(2)
  })

  it('carries on without a catalog when the CLI cannot print its models', async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'antumi-codex-catalog-'))
    const stage = { sessionsRoot: root, conversationId: 'conversation', stageId: 'stage' }
    const provider = { models: [model('m', { contextWindow: 1_000_000 })] }
    expect(await prepareCodexProviderCatalog(stage, provider, { command: 'codex', run: async () => { throw new Error('unknown command') } })).toEqual({})
    expect(await prepareCodexProviderCatalog(stage, provider, { command: 'codex', run: async () => 'not json' })).toEqual({})
    expect(await prepareCodexProviderCatalog(stage, { models: [model('plain')] }, { command: 'codex', run: async () => JSON.stringify(bundled) })).toEqual({})
  })
})
