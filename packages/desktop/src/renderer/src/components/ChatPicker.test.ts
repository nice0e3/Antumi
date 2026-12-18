import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { setLocale } from '../i18n'
import { ChatModelMenu, filterPickerOptions, firstMatchingOption, keepPickerSections, matchesPickerSearch, PickerChoices, shouldSubmitPickerSearch, type ModelOption, type PickerOption } from './ChatPicker'

const opus: ModelOption = {
  value: 'anthropic/claude-opus-4-6',
  label: 'Claude Opus',
  description: 'Deep reasoning model',
  suffix: '1M · 1x',
  efforts: [
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' }
  ]
}
const sonnet: ModelOption = {
  value: 'anthropic/claude-sonnet-4-6',
  label: 'Claude Sonnet',
  description: 'Balanced model',
  suffix: '200K',
  efforts: []
}
const deepseek: ModelOption = {
  value: 'deepseek/deepseek-reasoner',
  label: 'DeepSeek R1',
  description: '推理强化模型',
  efforts: []
}
const models: ModelOption[] = [opus, sonnet, deepseek]

beforeEach(() => setLocale('zh-CN'))

describe('matchesPickerSearch', () => {
  it('matches all options when the query is blank', () => {
    expect(models.filter((option) => matchesPickerSearch(option, ''))).toEqual(models)
    expect(models.filter((option) => matchesPickerSearch(option, '   '))).toEqual(models)
  })

  it('matches case-insensitively across label, model id, description and suffix with multi-term AND', () => {
    expect(matchesPickerSearch(opus, 'OPUS')).toBe(true)
    expect(matchesPickerSearch(opus, 'claude-opus-4-6')).toBe(true)
    expect(matchesPickerSearch(opus, 'anthropic 1m')).toBe(true)
    expect(matchesPickerSearch(opus, 'deep reasoning')).toBe(true)
    expect(matchesPickerSearch(deepseek, 'deepseek reasoner')).toBe(true)
    expect(matchesPickerSearch(deepseek, '推理')).toBe(true)
    expect(matchesPickerSearch(sonnet, 'opus')).toBe(false)
    expect(matchesPickerSearch(opus, 'claude mini')).toBe(false)
  })
})

describe('filterPickerOptions', () => {
  it('places exact model name or ID matches above a matching automatic option so Enter picks the explicit model', () => {
    const quickOptions: PickerOption[] = [
      { value: '', label: '自动（GPT-5 Mini）', description: '最便宜的小模型' },
      { value: 'gpt-5', label: 'GPT-5', description: 'Flagship model' },
      { value: 'openai/gpt-5-mini', label: 'GPT-5 Mini', description: 'Fast small model' }
    ]

    const byName = filterPickerOptions(quickOptions, 'GPT-5 Mini')
    expect(byName.map((option) => option.value)).toEqual(['openai/gpt-5-mini', ''])
    expect(firstMatchingOption(byName, 'GPT-5 Mini')?.value).toBe('openai/gpt-5-mini')

    const byShortId = filterPickerOptions(quickOptions, 'gpt-5-mini')
    expect(byShortId.map((option) => option.value)).toEqual(['openai/gpt-5-mini'])
    expect(firstMatchingOption(byShortId, 'gpt-5-mini')?.value).toBe('openai/gpt-5-mini')

    const byFullId = filterPickerOptions(quickOptions, 'openai/gpt-5-mini')
    expect(byFullId.map((option) => option.value)).toEqual(['openai/gpt-5-mini'])
    expect(firstMatchingOption(byFullId, 'openai/gpt-5-mini')?.value).toBe('openai/gpt-5-mini')

    const byPrefixTokens = filterPickerOptions(quickOptions, 'gpt mini')
    expect(byPrefixTokens.map((option) => option.value)).toEqual(['openai/gpt-5-mini', ''])
    expect(firstMatchingOption(byPrefixTokens, 'gpt mini')?.value).toBe('openai/gpt-5-mini')

    const byPartialToken = filterPickerOptions(quickOptions, 'mini')
    expect(byPartialToken.map((option) => option.value)).toEqual(['openai/gpt-5-mini', ''])
    expect(firstMatchingOption(byPartialToken, 'mini')?.value).toBe('openai/gpt-5-mini')

    const byAuto = filterPickerOptions(quickOptions, '自动')
    expect(byAuto.map((option) => option.value)).toEqual([''])
    expect(firstMatchingOption(byAuto, '自动')?.value).toBe('')
  })

  it('handles danmaku auto-matched small models in Chinese and English and restores automatic when searched', () => {
    const zhOptions: PickerOption[] = [
      { value: '', label: '自动匹配小模型（GPT-5 Mini）' },
      { value: 'gpt-5-mini', label: 'GPT-5 Mini' },
      { value: 'gpt-5-nano', label: 'GPT-5 Nano' }
    ]
    const zhExplicit = filterPickerOptions(zhOptions, 'GPT-5 Mini')
    expect(zhExplicit[0]?.value).toBe('gpt-5-mini')
    expect(firstMatchingOption(zhExplicit, 'GPT-5 Mini')?.value).toBe('gpt-5-mini')
    const zhAuto = filterPickerOptions(zhOptions, '自动')
    expect(zhAuto.map((option) => option.value)).toEqual([''])
    expect(firstMatchingOption(zhAuto, '自动')?.value).toBe('')

    const enOptions: PickerOption[] = [
      { value: '', label: 'Auto small model (GPT-5 Mini)' },
      { value: 'gpt-5-mini', label: 'GPT-5 Mini' }
    ]
    const enExplicit = filterPickerOptions(enOptions, 'GPT-5 Mini')
    expect(enExplicit[0]?.value).toBe('gpt-5-mini')
    expect(firstMatchingOption(enExplicit, 'GPT-5 Mini')?.value).toBe('gpt-5-mini')
    const enAuto = filterPickerOptions(enOptions, 'Auto')
    expect(enAuto.map((option) => option.value)).toEqual([''])
    expect(firstMatchingOption(enAuto, 'Auto')?.value).toBe('')
  })

  it('ranks explicit name/ID matches ahead of description-only default entries and preserves original order within tiers', () => {
    const memberOptions: PickerOption[] = [
      { value: '', label: 'Agent 默认模型', description: 'GPT-5 Mini' },
      { value: 'gpt-5-turbo', label: 'GPT-5 Turbo', description: 'Faster than mini' },
      { value: 'gpt-5-mini', label: 'GPT-5 Mini', description: 'Small model' }
    ]
    expect(filterPickerOptions(memberOptions, 'GPT-5 Mini').map((option) => option.value)).toEqual(['gpt-5-mini', '', 'gpt-5-turbo'])
    expect(filterPickerOptions(memberOptions, 'gpt mini').map((option) => option.value)).toEqual(['gpt-5-mini', '', 'gpt-5-turbo'])
    expect(filterPickerOptions(memberOptions, '默认').map((option) => option.value)).toEqual([''])
    expect(filterPickerOptions(memberOptions, '   ').map((option) => option.value)).toEqual(['', 'gpt-5-turbo', 'gpt-5-mini'])
  })
})

describe('shouldSubmitPickerSearch', () => {
  it('submits on plain Enter and ignores IME composition or other keys', () => {
    expect(shouldSubmitPickerSearch({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(true)
    expect(shouldSubmitPickerSearch({ key: 'Enter', isComposing: true, keyCode: 13 })).toBe(false)
    expect(shouldSubmitPickerSearch({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(false)
    expect(shouldSubmitPickerSearch({ key: 'ArrowDown', isComposing: false, keyCode: 40 })).toBe(false)
  })
})

describe('firstMatchingOption', () => {
  it('does not pick blindly when the search query is blank', () => {
    expect(firstMatchingOption(models, '')).toBeUndefined()
    expect(firstMatchingOption(models, '   ')).toBeUndefined()
  })

  it('returns the first enabled option when filtered and undefined when all matches are disabled', () => {
    const disabledOpus: ModelOption = { ...opus, disabled: true }
    expect(firstMatchingOption([disabledOpus, sonnet], 'claude')).toBe(sonnet)
    expect(firstMatchingOption([disabledOpus], 'opus')).toBeUndefined()
    expect(firstMatchingOption([], 'opus')).toBeUndefined()
  })
})

describe('PickerChoices', () => {
  it('renders a fixed search header and dedicated scroll list when searchable, including the empty note', () => {
    const html = renderToStaticMarkup(createElement(PickerChoices, {
      heading: '目标分支',
      options: [],
      value: null,
      search: { label: '搜索分支', empty: '没有匹配的分支' },
      onSelect: () => {}
    }))

    expect(html).toContain('<div class="chat-picker-header">')
    expect(html).toContain('data-menu-search=""')
    expect(html).toContain('placeholder="搜索分支"')
    expect(html).toContain('</div><div class="chat-picker-scroll" data-menu-scroll="">')
    expect(html).toContain('<p class="menu-note">没有匹配的分支</p>')
  })

  it('lists options under their section headings, each heading once, with or without search', () => {
    const options: PickerOption[] = [
      { value: 'a', label: 'Reviewer', section: '审查' },
      { value: 'b', label: 'Explorer', section: '审查' },
      { value: 'c', label: 'Tester', section: '验证' },
      { value: 'd', label: 'Loose' }
    ]
    for (const search of [undefined, { label: '搜索', empty: '无' }]) {
      const html = renderToStaticMarkup(createElement(PickerChoices, { heading: '智能体', options, value: null, search, onSelect: () => {} }))
      expect(html.split('chat-picker-section').length - 1).toBe(2)
      expect(html.indexOf('审查')).toBeLessThan(html.indexOf('Reviewer'))
      expect(html.indexOf('Explorer')).toBeLessThan(html.indexOf('验证'))
      expect(html.indexOf('验证')).toBeLessThan(html.indexOf('Tester'))
    }
  })
})

describe('keepPickerSections', () => {
  it('keeps ranked matches under their sections, in the list\'s section order', () => {
    const options: PickerOption[] = [
      { value: 'a', label: 'Code reviewer', section: '审查' },
      { value: 'b', label: 'Test', section: '验证' },
      { value: 'c', label: 'Test reviewer', section: '审查' },
      { value: 'd', label: 'Loose test' }
    ]
    // Ranked alone, the exact match from the second section would lead and split the first.
    const ranked = filterPickerOptions(options, 'test')
    expect(ranked.map((option) => option.value)).toEqual(['b', 'c', 'd'])
    expect(keepPickerSections(ranked, options).map((option) => option.value)).toEqual(['c', 'b', 'd'])
  })

  it('leaves a list without sections in its ranked order', () => {
    const options: PickerOption[] = [{ value: 'a', label: 'Auto (mini)' }, { value: 'mini', label: 'Mini' }]
    const ranked = filterPickerOptions(options, 'mini')
    expect(keepPickerSections(ranked, options)).toEqual(ranked)
  })
})

describe('ChatModelMenu', () => {
  it('renders a fixed search header above the scroll container and keeps efforts navigable in a sibling footer', () => {
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: opus.value,
      effort: 'high',
      switching: null,
      efforts: opus.efforts,
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html).toContain('<div class="chat-picker-header">')
    expect(html).toContain('data-menu-search=""')
    expect(html).toContain('placeholder="搜索模型"')
    expect(html).toContain('</div><div class="chat-picker-scroll" data-menu-scroll="">')
    expect(html).toContain('Claude Opus')
    expect(html).toContain('Claude Sonnet')
    expect(html).toContain('</div><div class="chat-picker-efforts">')
    expect(html).toContain('<div class="chat-picker-chips" data-menu-group="">')
    expect(html).toContain('aria-checked="true" class="chat-picker-chip">高</button>')
    expect(html.indexOf('chat-picker-header')).toBeLessThan(html.indexOf('chat-picker-scroll'))
    expect(html.indexOf('chat-picker-scroll')).toBeLessThan(html.indexOf('chat-picker-efforts'))
  })

  it('omits the search input when only one model is offered', () => {
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models: [sonnet],
      model: sonnet.value,
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html).not.toContain('chat-picker-header')
    expect(html).not.toContain('data-menu-search')
    expect(html).toContain('<div class="chat-picker-scroll" data-menu-scroll="">')
    expect(html).toContain('Claude Sonnet')
    expect(html).not.toContain('chat-picker-efforts')
  })

  it('renders English search copy when locale is en', () => {
    setLocale('en')
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: sonnet.value,
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html).toContain('placeholder="Search models"')
    expect(html).toContain('aria-label="Search models"')
  })
})

describe('ChatModelMenu default entry', () => {
  const defaultChoice = { label: '默认', description: 'Antigravity Flash' }

  it('offers the default above the models, checked while nothing is picked', () => {
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: null,
      effort: null,
      switching: null,
      efforts: opus.efforts,
      defaultChoice,
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html.indexOf('title="默认"')).toBeLessThan(html.indexOf('Claude Opus'))
    // Only the default can hold the check while nothing is picked.
    expect(html.split('aria-checked="true"').length - 1).toBe(1)
  })

  it('keeps the default unchecked once a model is picked', () => {
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: opus.value,
      effort: null,
      switching: null,
      efforts: [],
      defaultChoice,
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html).toContain('title="默认"')
    // The check belongs to the picked model alone; a second "true" would mean the default stayed checked.
    expect(html.split('aria-checked="true"').length - 1).toBe(1)
  })

  it('omits the entry when the caller offers no default', () => {
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: null,
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html).not.toContain('title="默认"')
  })

  it('shows a model refresh button in the menu header only when onRefresh is given', () => {
    const plain = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: null,
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {}
    }))
    expect(plain).not.toContain('chat-picker-refresh')

    const withRefresh = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: null,
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {},
      onRefresh: () => {}
    }))
    expect(withRefresh).toContain('chat-picker-refresh')
    expect(withRefresh).not.toContain('aria-busy="true"')

    const singleBusy = renderToStaticMarkup(createElement(ChatModelMenu, {
      models: [opus],
      model: null,
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {},
      onRefresh: () => {},
      refreshing: true
    }))
    expect(singleBusy).toContain('chat-picker-refresh')
    expect(singleBusy).toContain('aria-busy="true"')

    const failed = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: null,
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {},
      onRefresh: () => {},
      refreshFailed: true
    }))
    expect(failed).toContain('data-tone="warning"')
  })
})
