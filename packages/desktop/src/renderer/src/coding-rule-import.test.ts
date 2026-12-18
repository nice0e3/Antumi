import { describe, expect, it } from 'vitest'
import { MAX_CODING_RULE_CONTENT_CHARS, MAX_CODING_RULE_NAME_CHARS } from '@antumi/protocol'
import {
  MAX_CODING_RULE_TEXT_BYTES,
  importCodingRulesFromBytes,
  importCodingRulesFromText
} from './coding-rule-import'

const encoder = new TextEncoder()

async function deflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()
  const copy = new Uint8Array(input.byteLength)
  copy.set(input)
  const writeDone = writer.write(copy).then(() => writer.close())
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      total += value.byteLength
    }
  }
  await writeDone
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

// Builds a minimal standard ZIP archive (store or deflate-raw) for testing .docx import.
async function buildZip(entries: readonly { name: string; content: string; deflate?: boolean }[]): Promise<Uint8Array> {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const raw = encoder.encode(entry.content)
    const compressed = entry.deflate ? await deflateRaw(raw) : raw
    const method = entry.deflate ? 8 : 0

    const local = new Uint8Array(30 + nameBytes.length + compressed.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, method, true)
    lv.setUint32(18, compressed.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(compressed, 30 + nameBytes.length)
    localParts.push(local)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, method, true)
    cv.setUint32(20, compressed.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)

    offset += local.length
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const total = offset + centralSize + eocd.length
  const archive = new Uint8Array(total)
  let cursor = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    archive.set(part, cursor)
    cursor += part.length
  }
  return archive
}

describe('coding-rule-import', () => {
  it('parses Markdown with YAML frontmatter, clears untrusted projectPath, and flags unknown agents', () => {
    const markdown = [
      '---',
      'name: TypeScript 严格模式',
      'description: 避免裸类型断言与静默吞异常',
      'scope: project',
      'projectPath: /etc/untrusted-path',
      'precedence: override',
      'workMode: develop',
      'agents:',
      '  - claude',
      '  - codex',
      '  - future-unknown-agent',
      '---',
      '',
      'Always enable strict mode and handle errors explicitly.'
    ].join('\n')

    const result = importCodingRulesFromText(markdown, 'ts-strict.md')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.rules).toHaveLength(1)
    expect(result.rules[0]).toMatchObject({
      name: 'TypeScript 严格模式',
      description: '避免裸类型断言与静默吞异常',
      scope: 'project',
      precedence: 'override',
      workMode: 'develop',
      agents: ['claude', 'codex'],
      content: 'Always enable strict mode and handle errors explicitly.',
      format: 'markdown'
    })
    expect(result.rules[0]?.warnings).toEqual([
      { kind: 'project-path-cleared' },
      { kind: 'unmatched-agents', names: ['future-unknown-agent'] }
    ])
  })

  it('parses Cursor .mdc rules and warns transparently when globs or alwaysApply:false are present', () => {
    const mdc = [
      '---',
      'description: React component style rules',
      'globs: src/**/*.tsx',
      'alwaysApply: false',
      '---',
      '',
      '# React Rules',
      '',
      'Prefer function components with explicit prop types.'
    ].join('\n')

    const result = importCodingRulesFromText(mdc, 'react-rules.mdc')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.rules[0]).toMatchObject({
      name: 'React Rules',
      description: 'React component style rules',
      format: 'mdc'
    })
    expect(result.rules[0]?.warnings).toContainEqual({ kind: 'globs-ignored', globs: 'src/**/*.tsx' })
  })

  it('infers names cleanly from dotfiles and plain text files', () => {
    const dotfile = importCodingRulesFromText('Use 2-space indentation everywhere.', '.cursorrules')
    expect(dotfile.ok).toBe(true)
    if (dotfile.ok) {
      expect(dotfile.rules[0]?.name).toBe('cursorrules')
      expect(dotfile.rules[0]?.content).toBe('Use 2-space indentation everywhere.')
    }

    const txt = importCodingRulesFromText('Run tests before finishing.', 'C:\\docs\\backend-rules.txt')
    expect(txt.ok).toBe(true)
    if (txt.ok) {
      expect(txt.rules[0]?.name).toBe('backend-rules')
      expect(txt.rules[0]?.format).toBe('text')
    }
  })

  it('decodes UTF-8 BOM, UTF-16LE BOM, and GB18030 Chinese text files cleanly', async () => {
    // UTF-8 BOM
    const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode('# 规范\n保持函数精简。')])
    const r1 = await importCodingRulesFromBytes(utf8Bom, 'bom.md')
    expect(r1.ok).toBe(true)
    if (r1.ok) {
      expect(r1.rules[0]?.name).toBe('规范')
      expect(r1.rules[0]?.warnings).toEqual([])
    }

    // UTF-16LE BOM ("Rule")
    const utf16le = new Uint8Array([0xff, 0xfe, 0x52, 0x00, 0x75, 0x00, 0x6c, 0x00, 0x65, 0x00])
    const r2 = await importCodingRulesFromBytes(utf16le, 'win.txt')
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      expect(r2.rules[0]?.content).toBe('Rule')
      expect(r2.rules[0]?.warnings).toContainEqual({ kind: 'encoding-fallback', encoding: 'utf-16le' })
    }

    // GBK / GB18030 bytes for "编码规范" (B1 E0 C2 EB B9 E6 B7 B6)
    const gbkBytes = new Uint8Array([0xb1, 0xe0, 0xc2, 0xeb, 0xb9, 0xe6, 0xb7, 0xb6])
    const r3 = await importCodingRulesFromBytes(gbkBytes, 'gbk-note.txt')
    expect(r3.ok).toBe(true)
    if (r3.ok) {
      expect(r3.rules[0]?.content).toBe('编码规范')
      expect(r3.rules[0]?.warnings).toContainEqual({ kind: 'encoding-fallback', encoding: 'gb18030' })
    }
  })

  it('imports single and batch JSON/YAML rule packs and falls back to raw content for generic configs', () => {
    const batchJson = JSON.stringify({
      rules: [
        { name: 'Security', content: 'Never log secrets.', precedence: 'override' },
        { name: 'Testing', content: 'Add unit tests for every fix.', workMode: 'develop' }
      ]
    })
    const batch = importCodingRulesFromText(batchJson, 'team-rules.json')
    expect(batch.ok).toBe(true)
    if (batch.ok) {
      expect(batch.rules).toHaveLength(2)
      expect(batch.rules[0]).toMatchObject({ name: 'Security', precedence: 'override', format: 'json' })
      expect(batch.rules[1]).toMatchObject({ name: 'Testing', workMode: 'develop', format: 'json' })
    }

    const yamlPack = [
      'rules:',
      '  - name: API Errors',
      '    description: Unified error envelope',
      '    content: Return structured error codes.'
    ].join('\n')
    const yamlRes = importCodingRulesFromText(yamlPack, 'rules.yaml')
    expect(yamlRes.ok).toBe(true)
    if (yamlRes.ok) {
      expect(yamlRes.rules[0]).toMatchObject({ name: 'API Errors', description: 'Unified error envelope', format: 'yaml' })
    }

    const genericYaml = 'indent: 2\nquotes: single\n'
    const fallback = importCodingRulesFromText(genericYaml, 'style.yml')
    expect(fallback.ok).toBe(true)
    if (fallback.ok) {
      expect(fallback.rules[0]?.content).toContain('indent: 2')
      expect(fallback.rules[0]?.warnings).toContainEqual({ kind: 'fallback-raw', format: 'yaml' })
    }
  })

  it('converts HTML documents into clean Markdown while stripping scripts and styles', () => {
    const html = [
      '<!doctype html>',
      '<html><head><title>团队规范</title><style>body{color:red}</style></head>',
      '<body>',
      '<script>alert("xss")</script>',
      '<h1>编码约定</h1>',
      '<p>所有接口必须做 <strong>参数校验</strong>。</p>',
      '<ul><li>禁止使用 <code>any</code></li><li>提交前运行测试</li></ul>',
      '<pre><code class="language-ts">const ok: boolean = true</code></pre>',
      '</body></html>'
    ].join('\n')

    const result = importCodingRulesFromText(html, 'wiki-export.html')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const rule = result.rules[0]!
    expect(rule.format).toBe('html')
    expect(rule.name).toBe('编码约定')
    expect(rule.content).not.toContain('alert(')
    expect(rule.content).not.toContain('color:red')
    expect(rule.content).toContain('**参数校验**')
    expect(rule.content).toContain('- 禁止使用 `any`')
    expect(rule.content).toContain('```ts\nconst ok: boolean = true\n```')
    expect(rule.warnings).toContainEqual({ kind: 'converted', format: 'html' })
  })

  it('extracts compressed .docx Word documents (headings, lists, tables, entities) into Markdown', async () => {
    const coreXml = '<?xml version="1.0"?><cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>前端代码规范</dc:title></cp:coreProperties>'
    const documentXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>类型与泛型 &lt;T&gt;</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>禁止裸类型断言</w:t></w:r></w:p>',
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>要求</w:t></w:r></w:p></w:tc></w:tr>',
      '<w:tr><w:tc><w:p><w:r><w:t>日志</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>禁止打印密钥</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      '</w:body></w:document>'
    ].join('')

    const docxBytes = await buildZip([
      { name: 'docProps/core.xml', content: coreXml, deflate: true },
      { name: 'word/document.xml', content: documentXml, deflate: true }
    ])

    const result = await importCodingRulesFromBytes(docxBytes, 'frontend-rules.docx')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const rule = result.rules[0]!
    expect(rule.format).toBe('docx')
    expect(rule.name).toBe('前端代码规范')
    expect(rule.content).toContain('# 类型与泛型 <T>')
    expect(rule.content).toContain('- 禁止裸类型断言')
    expect(rule.content).toContain('| 项目 | 要求 |')
    expect(rule.content).toContain('| 日志 | 禁止打印密钥 |')
    expect(rule.warnings).toContainEqual({ kind: 'converted', format: 'docx' })
  })

  it('rejects unsupported binary formats gracefully and warns when truncating oversized fields', async () => {
    const pdf = await importCodingRulesFromBytes(encoder.encode('%PDF-1.7\n...'), 'spec.pdf')
    expect(pdf).toEqual({ ok: false, error: 'unsupported-pdf', sourceName: 'spec.pdf' })

    const oldDoc = await importCodingRulesFromBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'old.doc')
    expect(oldDoc).toEqual({ ok: false, error: 'unsupported-legacy-doc', sourceName: 'old.doc' })

    const png = await importCodingRulesFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image.png')
    expect(png).toEqual({ ok: false, error: 'binary', sourceName: 'image.png' })

    const badDocx = await importCodingRulesFromBytes(encoder.encode('not a zip'), 'broken.docx')
    expect(badDocx).toEqual({ ok: false, error: 'invalid-docx', sourceName: 'broken.docx' })

    const tooLarge = importCodingRulesFromText('a'.repeat(MAX_CODING_RULE_TEXT_BYTES + 10), 'huge.md')
    expect(tooLarge).toEqual({ ok: false, error: 'too-large', sourceName: 'huge.md' })

    const empty = importCodingRulesFromText('   \n\t  ', 'empty.md')
    expect(empty).toEqual({ ok: false, error: 'empty', sourceName: 'empty.md' })

    const longName = '规'.repeat(MAX_CODING_RULE_NAME_CHARS + 10)
    const longContent = 'x'.repeat(MAX_CODING_RULE_CONTENT_CHARS + 50)
    const truncated = importCodingRulesFromText(`---\nname: ${longName}\n---\n${longContent}`, 'long.md')
    expect(truncated.ok).toBe(true)
    if (truncated.ok) {
      expect(truncated.rules[0]?.name.length).toBeLessThanOrEqual(MAX_CODING_RULE_NAME_CHARS)
      expect(truncated.rules[0]?.content.length).toBeLessThanOrEqual(MAX_CODING_RULE_CONTENT_CHARS)
      expect(truncated.rules[0]?.warnings).toContainEqual({ kind: 'truncated', field: 'name', limit: MAX_CODING_RULE_NAME_CHARS })
      expect(truncated.rules[0]?.warnings).toContainEqual({ kind: 'truncated', field: 'content', limit: MAX_CODING_RULE_CONTENT_CHARS })
    }
  })
})
