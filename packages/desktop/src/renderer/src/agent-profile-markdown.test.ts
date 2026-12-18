import { describe, expect, it } from 'vitest'
import { AgentProfileFields, type SkillRepo } from '@antumi/protocol'
import {
  MAX_AGENT_PROFILE_MARKDOWN_BYTES,
  agentProfileMarkdownFilename,
  formatAgentProfileMarkdown,
  parseAgentProfileMarkdown
} from './agent-profile-markdown'

const skillRepos: SkillRepo[] = [
  {
    id: 'team-skills',
    url: 'https://example.com/skills.git',
    commit: '0123456789abcdef0123456789abcdef01234567',
    previousCommit: null,
    installedAt: 1,
    updatedAt: 1,
    plugin: null,
    skills: [
      { name: 'code-review', description: 'Review code', dir: 'skills/code-review', problem: null },
      { name: 'broken-skill', description: 'Broken', dir: 'skills/broken', problem: 'missing SKILL.md' }
    ]
  }
]

describe('parseAgentProfileMarkdown', () => {
  it('parses Claude Code style agent markdown with frontmatter, tools, skills and body', () => {
    const markdown = [
      '---',
      'name: security-reviewer',
      'description: Reviews pull requests for security issues',
      'tools: Read, Grep, Glob',
      'model: sonnet',
      'skills:',
      '  - code-review',
      '  - missing-skill',
      'color: blue',
      '---',
      '',
      'You are a careful security reviewer.',
      '',
      'Focus on auth and injection bugs.'
    ].join('\n')

    const parsed = parseAgentProfileMarkdown(markdown, {
      installed: ['claude', 'codex'],
      skillRepos,
      mcpServers: ['github']
    })

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(AgentProfileFields.safeParse(parsed.fields).success).toBe(true)
    expect(parsed.fields).toMatchObject({
      name: 'security-reviewer',
      description: 'Reviews pull requests for security issues',
      instructions: 'You are a careful security reviewer.\n\nFocus on auth and injection bugs.',
      agent: 'claude',
      model: null,
      effort: null,
      capability: 'readOnly',
      delegationMode: null,
      skills: [{ repo: 'team-skills', skill: 'code-review' }],
      mcpServers: null,
      audience: 'user'
    })
    expect(parsed.warnings).toEqual([{ kind: 'unmatched-skills', names: ['missing-skill'] }])
  })

  it('reads unquoted Claude Code descriptions that contain colons', () => {
    const markdown = [
      '---',
      'name: code-reviewer',
      'description: Use this agent after writing code. Examples: <example>Context: the user wrote a function</example>',
      'tools: Read, Edit',
      'model: sonnet',
      '---',
      'Review the code.'
    ].join('\n')

    const parsed = parseAgentProfileMarkdown(markdown, { installed: ['claude'] })

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.fields).toMatchObject({
      name: 'code-reviewer',
      description: 'Use this agent after writing code. Examples: <example>Context: the user wrote a function</example>',
      instructions: 'Review the code.',
      capability: 'develop'
    })
  })

  it('derives develop capability from write tools, zero-indent lists and respects disallowedTools', () => {
    const withWrite = parseAgentProfileMarkdown('---\nname: builder\ntools: [Read, Edit, Bash]\n---\nFix bugs.', {
      installed: ['codex']
    })
    expect(withWrite.ok && withWrite.fields.capability).toBe('develop')

    const zeroIndent = parseAgentProfileMarkdown('---\nname: zero-indent\ntools:\n- Read\n- Edit\nskills:\n- code-review\n---\nWork.', {
      installed: ['claude'],
      skillRepos
    })
    expect(zeroIndent.ok).toBe(true)
    if (zeroIndent.ok) {
      expect(zeroIndent.fields.capability).toBe('develop')
      expect(zeroIndent.fields.skills).toEqual([{ repo: 'team-skills', skill: 'code-review' }])
    }

    const disallowedWrite = parseAgentProfileMarkdown('---\nname: auditor\ntools: Read, Edit\ndisallowedTools: Edit\n---\nAudit only.', {
      installed: ['claude']
    })
    expect(disallowedWrite.ok && disallowedWrite.fields.capability).toBe('readOnly')
  })

  it('supports OpenCode style boolean tools map, inline comments and YAML null literals', () => {
    const readOnly = parseAgentProfileMarkdown('---\nname: reader # inline comment\ntools:\n  write: false # disabled\n  edit: false\n  bash: false\nagent: opencode # engine\nmodel: null\neffort: ~\nskills: null\nmcpServers: ~\n---\nRead only.', {
      installed: ['opencode'],
      skillRepos,
      mcpServers: ['github']
    })
    expect(readOnly.ok).toBe(true)
    if (readOnly.ok) {
      expect(readOnly.warnings).toEqual([])
      expect(readOnly.fields).toMatchObject({
        name: 'reader',
        agent: 'opencode',
        model: null,
        effort: null,
        capability: 'readOnly',
        skills: null,
        mcpServers: null
      })
    }

    const develop = parseAgentProfileMarkdown('---\nname: "Reviewer #1" # comment\ncapability: develop # allow edits\nskills: [code-review] # matched\n---\nWrite code.', {
      installed: ['claude'],
      skillRepos
    })
    expect(develop.ok).toBe(true)
    if (develop.ok) {
      expect(develop.fields).toMatchObject({
        name: 'Reviewer #1',
        capability: 'develop',
        skills: [{ repo: 'team-skills', skill: 'code-review' }]
      })
    }
  })

  it('falls back to first markdown heading (preserving C#/F#) or filename when frontmatter is absent', () => {
    const withHeading = parseAgentProfileMarkdown('# C# Reviewer ###\n\nCheck changelog and tags.', {
      filename: 'fallback.md',
      installed: ['claude']
    })
    expect(withHeading.ok).toBe(true)
    if (withHeading.ok) {
      expect(withHeading.fields.name).toBe('C# Reviewer')
      expect(withHeading.fields.instructions).toBe('# C# Reviewer ###\n\nCheck changelog and tags.')
    }

    const plainSharp = parseAgentProfileMarkdown('# C#\n\nReview .NET code.', { installed: ['claude'] })
    expect(plainSharp.ok && plainSharp.fields.name).toBe('C#')

    const fromFile = parseAgentProfileMarkdown('Always answer with concise bullet points.', {
      filename: 'docs-helper.md',
      installed: ['claude']
    })
    expect(fromFile.ok).toBe(true)
    if (fromFile.ok) {
      expect(fromFile.fields.name).toBe('docs-helper')
      expect(fromFile.fields.instructions).toBe('Always answer with concise bullet points.')
    }
  })

  it('rejects empty, skeleton-only, or oversized UTF-8 markdown and warns on truncated fields', () => {
    expect(parseAgentProfileMarkdown('   \n\t ', { installed: ['claude'] })).toEqual({ ok: false, error: 'empty' })
    expect(parseAgentProfileMarkdown('---\n---\n', { installed: ['claude'] })).toEqual({ ok: false, error: 'empty' })
    expect(parseAgentProfileMarkdown('a'.repeat(MAX_AGENT_PROFILE_MARKDOWN_BYTES + 1), { installed: ['claude'] })).toEqual({ ok: false, error: 'too-large' })
    // 3 bytes per CJK character: 50_000 chars = 150_000 bytes > 128 KB even though length < 128 * 1024.
    expect(parseAgentProfileMarkdown('中'.repeat(50_000), { installed: ['claude'] })).toEqual({ ok: false, error: 'too-large' })

    const longName = '测'.repeat(70)
    const parsed = parseAgentProfileMarkdown(`---\nname: ${longName}\n---\nBody`, { installed: ['claude'] })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.fields.name).toHaveLength(60)
      expect(parsed.warnings).toContainEqual({ kind: 'truncated', field: 'name', limit: 60 })
    }
  })

  it('round-trips exported Antumi agent profiles including --- lines in multiline fields and empty skill/mcp overrides', () => {
    const original = {
      name: 'PR: 审查专家',
      description: '第一行说明\n---\n...\n第二行: 含冒号',
      instructions: '检查边界条件与测试覆盖。\n\n给出简明结论。',
      agent: 'claude' as const,
      model: 'claude-sonnet-4-6',
      effort: 'high',
      capability: 'develop' as const,
      delegationMode: 'acceptEdits' as const,
      skills: [{ repo: 'team-skills', skill: 'code-review' }],
      mcpServers: ['github'],
      audience: 'both' as const
    }

    const exported = formatAgentProfileMarkdown(original)
    const reparsed = parseAgentProfileMarkdown(exported, {
      installed: ['claude'],
      skillRepos,
      mcpServers: ['github']
    })

    expect(reparsed.ok).toBe(true)
    if (!reparsed.ok) return
    expect(reparsed.warnings).toEqual([])
    expect(AgentProfileFields.safeParse(reparsed.fields).success).toBe(true)
    expect(reparsed.fields).toMatchObject(original)

    const noInherit = formatAgentProfileMarkdown({
      ...original,
      skills: [],
      mcpServers: [],
      model: null,
      effort: null,
      capability: 'readOnly',
      delegationMode: null,
      audience: 'user'
    })
    const reparsedNoInherit = parseAgentProfileMarkdown(noInherit, { installed: ['claude'], skillRepos, mcpServers: ['github'] })
    expect(reparsedNoInherit.ok).toBe(true)
    if (reparsedNoInherit.ok) {
      expect(reparsedNoInherit.fields.skills).toEqual([])
      expect(reparsedNoInherit.fields.mcpServers).toEqual([])
    }
  })

  it('handles BOM, CRLF, folded blocks with paragraphs, fallback agent selection and mcp warnings', () => {
    const markdown = '\uFEFF---\r\nname: "API, Reviewer"\r\ndescription: >-\r\n  First line\r\n  second line\r\n\r\n  Second paragraph\r\nagent: unknown-cli\r\nmodel: sonnet\r\naudience: channels\r\nmcpServers: [github, missing-mcp]\r\n---\r\nCheck endpoints.\r\n'
    const parsed = parseAgentProfileMarkdown(markdown, {
      installed: ['hermes', 'claude'],
      mcpServers: ['github'],
      defaultProviders: { claude: 'my-provider' }
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(AgentProfileFields.safeParse(parsed.fields).success).toBe(true)
    // hermes neither supports readOnly nor lockdown, so claude is picked automatically.
    expect(parsed.fields).toMatchObject({
      name: 'API, Reviewer',
      description: 'First line second line\nSecond paragraph',
      instructions: 'Check endpoints.',
      agent: 'claude',
      model: null,
      modelProvider: 'my-provider',
      audience: 'channels',
      mcpServers: ['github']
    })
    expect(parsed.warnings).toEqual([{ kind: 'unmatched-mcp', names: ['missing-mcp'] }])
  })

  it('quotes YAML-sensitive values safely during export so round-trip stays lossless', () => {
    const special = {
      name: 'null',
      description: '# lead hash and: colon',
      instructions: '---\nnot frontmatter\n---',
      agent: 'claude' as const,
      model: null,
      effort: null,
      capability: 'readOnly' as const,
      delegationMode: null,
      skills: null,
      mcpServers: null,
      audience: 'user' as const
    }
    const exported = formatAgentProfileMarkdown(special)
    const reparsed = parseAgentProfileMarkdown(exported, { installed: ['claude'] })
    expect(reparsed.ok).toBe(true)
    if (reparsed.ok) {
      expect(reparsed.fields).toMatchObject(special)
    }

    for (const tricky of [':leading', '\\slash', '2026-01-01', '.inf', '0x10', 'y', 'line\u2028sep']) {
      const roundTripped = parseAgentProfileMarkdown(formatAgentProfileMarkdown({ ...special, name: tricky }), { installed: ['claude'] })
      expect(roundTripped.ok && roundTripped.fields.name).toBe(tricky)
    }

    const yamlEscapes = parseAgentProfileMarkdown('---\nname: "Don\'t \\"quote\\" \\x41"\n---\nGo.', { installed: ['claude'] })
    expect(yamlEscapes.ok && yamlEscapes.fields.name).toBe('Don\'t "quote" A')
  })

  it('handles prototype-pollution keys, leading horizontal rules, inline object lists, flow maps, and oversized models safely', () => {
    const polluted = parseAgentProfileMarkdown('---\n__proto__:\n  polluted: true\nconstructor: bad\nname: safe\n---\nWork.', {
      installed: ['claude']
    })
    expect(polluted.ok).toBe(true)
    expect('polluted' in Object.prototype).toBe(false)
    if (polluted.ok) expect(polluted.fields.name).toBe('safe')

    const horizontalRule = '---\n重要规则：不要修改已有测试\n---\n开始排查问题。'
    const fallbackBody = parseAgentProfileMarkdown(horizontalRule, {
      filename: 'rules.md',
      installed: ['claude']
    })
    expect(fallbackBody.ok).toBe(true)
    if (fallbackBody.ok) {
      expect(fallbackBody.fields.name).toBe('rules')
      expect(fallbackBody.fields.instructions).toBe(horizontalRule)
    }

    const claudeInlineMcp = [
      '---',
      'name: mcp-user',
      'tools: { write: true, edit: true }',
      'mcpServers:',
      '  - github',
      '  - linear:',
      '      command: npx',
      '---',
      'Use tools.'
    ].join('\n')
    const parsedInline = parseAgentProfileMarkdown(claudeInlineMcp, {
      installed: ['claude'],
      mcpServers: ['github', 'linear']
    })
    expect(parsedInline.ok).toBe(true)
    if (parsedInline.ok) {
      expect(parsedInline.fields.capability).toBe('develop')
      expect(parsedInline.fields.mcpServers).toEqual(['github', 'linear'])
      expect(parsedInline.warnings).toEqual([])
    }

    const commaMcp = parseAgentProfileMarkdown('---\nname: comma\nmcpServers: ["my,server"]\n---\nGo.', {
      installed: ['claude'],
      mcpServers: ['my,server']
    })
    expect(commaMcp.ok && commaMcp.fields.mcpServers).toEqual(['my,server'])

    const oversizedModel = parseAgentProfileMarkdown(
      `---\nname: long-model\nagent: claude\nmodel: ${'m'.repeat(201)}\neffort: ${'e'.repeat(201)}\n---\nGo.`,
      { installed: ['claude'] }
    )
    expect(oversizedModel.ok).toBe(true)
    if (oversizedModel.ok) {
      expect(oversizedModel.fields.model).toBeNull()
      expect(oversizedModel.fields.effort).toBeNull()
    }
  })

  it('drops external model/effort when the chosen engine uses a local default model provider', () => {
    const markdown = '---\nname: reviewer\nagent: claude\nmodel: claude-sonnet-4-6\neffort: high\n---\nReview.'
    const withProvider = parseAgentProfileMarkdown(markdown, {
      installed: ['claude'],
      defaultProviders: { claude: 'zhipu-glm' }
    })
    expect(withProvider.ok).toBe(true)
    if (withProvider.ok) {
      expect(withProvider.fields).toMatchObject({ agent: 'claude', modelProvider: 'zhipu-glm', model: null, effort: null })
    }
  })

  it('handles nested mcpServers objects, parameterized Claude tools, and OpenCode quoted/wildcard tool maps', () => {
    const nested = [
      '---',
      'name: dev-helper',
      'tools: Read, Bash(git:*), Edit(src/**)',
      'disallowedTools: Bash(rm:*)',
      'mcpServers:',
      '  github:',
      '    command: npx',
      '    args:',
      '      - -y',
      '      - "@modelcontextprotocol/server-github"',
      '  linear:',
      '    url: https://mcp.linear.app',
      'skills:',
      '  code-review: true',
      '  unused-skill: false',
      '---',
      'Implement safely.'
    ].join('\n')
    const parsed = parseAgentProfileMarkdown(nested, {
      installed: ['claude'],
      skillRepos,
      mcpServers: ['github']
    })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.fields).toMatchObject({
        capability: 'develop',
        skills: [{ repo: 'team-skills', skill: 'code-review' }],
        mcpServers: ['github']
      })
      expect(parsed.warnings).toEqual([{ kind: 'unmatched-mcp', names: ['linear'] }])
    }

    const wildcardWrite = parseAgentProfileMarkdown('---\nname: opencode-dev\ntools:\n  "*": true\n---\nEdit.', { installed: ['opencode'] })
    expect(wildcardWrite.ok && wildcardWrite.fields.capability).toBe('develop')

    const wildcardReadOnly = parseAgentProfileMarkdown('---\nname: opencode-ro\ntools:\n  "*": true\n  "Write": false\n  "Edit": false\n  "Bash": false\n---\nRead.', { installed: ['opencode'] })
    expect(wildcardReadOnly.ok && wildcardReadOnly.fields.capability).toBe('readOnly')

    const mixedParameterizedMap = parseAgentProfileMarkdown('---\nname: mixed-map\ntools:\n  "Bash(git:*)": true\n  "Bash(rm:*)": false\n---\nRun git.', { installed: ['claude'] })
    expect(mixedParameterizedMap.ok && mixedParameterizedMap.fields.capability).toBe('develop')

    const apostropheCommaList = parseAgentProfileMarkdown("---\nname: apostrophe\nskills: alice's-skill, code-review\n---\nGo.", {
      installed: ['claude'],
      skillRepos
    })
    expect(apostropheCommaList.ok).toBe(true)
    if (apostropheCommaList.ok) {
      expect(apostropheCommaList.fields.skills).toEqual([{ repo: 'team-skills', skill: 'code-review' }])
      expect(apostropheCommaList.warnings).toEqual([{ kind: 'unmatched-skills', names: ["alice's-skill"] }])
    }
  })

  it('normalizes field casing, keeps explicit agent when installed list is empty, and warns on list truncation', () => {
    const cased = parseAgentProfileMarkdown('---\nname: Cased\nagent: Codex\ncapability: read_write\ndelegationMode: accept-edits\naudience: Both\n---\nWork.', {
      installed: []
    })
    expect(cased.ok).toBe(true)
    if (cased.ok) {
      expect(cased.fields).toMatchObject({
        agent: 'codex',
        capability: 'develop',
        delegationMode: 'acceptEdits',
        audience: 'both'
      })
    }

    const manyMcp = Array.from({ length: 105 }, (_, index) => `srv-${index}`)
    const truncated = parseAgentProfileMarkdown(`---\nname: Many\nmcpServers: [${manyMcp.join(', ')}]\n---\nWork.`, {
      installed: ['claude'],
      mcpServers: manyMcp
    })
    expect(truncated.ok).toBe(true)
    if (truncated.ok) {
      expect(truncated.fields.mcpServers).toHaveLength(100)
      expect(truncated.warnings).toContainEqual({ kind: 'truncated', field: 'mcpServers', limit: 100 })
    }
  })
})

describe('agentProfileMarkdownFilename', () => {
  it('sanitizes profile names, preserves NFC accents, avoids Windows reserved device names, and caps length', () => {
    expect(agentProfileMarkdownFilename('Code Reviewer / v2')).toBe('Code-Reviewer-v2.md')
    expect(agentProfileMarkdownFilename('代码审查助手')).toBe('代码审查助手.md')
    expect(agentProfileMarkdownFilename('Cafe\u0301')).toBe('Café.md')
    expect(agentProfileMarkdownFilename('   ///   ')).toBe('agent.md')
    expect(agentProfileMarkdownFilename('CON')).toBe('CON-agent.md')
    expect(agentProfileMarkdownFilename('nul')).toBe('nul-agent.md')
    expect(agentProfileMarkdownFilename('COM1')).toBe('COM1-agent.md')
    expect(agentProfileMarkdownFilename('a'.repeat(120))).toBe(`${'a'.repeat(60)}.md`)
  })
})
