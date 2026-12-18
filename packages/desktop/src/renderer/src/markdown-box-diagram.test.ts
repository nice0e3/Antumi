import { describe, expect, it } from 'vitest'
import { graphemeDisplayWidth, isBoxDiagram, renderBoxDiagramSvg } from './markdown-box-diagram'

const SIMPLE_BOX = [
  '┌──────────┐',
  '│  Client  │',
  '└────┬─────┘',
  '     ▼',
  '┌──────────┐',
  '│  Server  │',
  '└──────────┘'
].join('\n')

const TWO_COLUMN_CJK_WIREFRAME = [
  '┌─────────────────── 左侧目录树 ──────────────────┬─────────────────── 右侧内容/动态区 ───────────────────┐',
  '│ 📌 项目概览                                      │ ┌───────────────────────────────────────────────────┐ │',
  '│   └─ 项目全景与开发命令                [fresh]  │ │ 🔄 后端服务：改了 3 个文件 + 2 条踩坑线索          │ │',
  '│                                                 │ │    4 分钟后自动整理   [ 立即整理 ]   [ 这次忽略 ]  │ │',
  '│ 🗂️ 模块树                                        │ └───────────────────────────────────────────────────┘ │',
  '│   ├─ ▾ core · 核心服务                          │                                                       │',
  '│   │   ├─ 会话与提示词拼装              [fresh]  │ ┌───────────────────────────────────────────────────┐ │',
  '│   │   ├─ 智能体记忆与复核              [fresh]  │ │ 📝 后端服务 · apps/server    来源：任务 #42 已验收 │ │',
  '│   │   └─ 聊天平台渠道                  [minor]  │ │ 原因：补齐保存队列重试边界，新增 2 条避坑约束      │ │',
  '│   └─ ▸ desktop · 桌面客户端                     │ │                                                   │ │',
  '│   ▸ 未整理目录(6) · 已忽略非源码(4)             │ │ 本次变更（共 2 处，展开完整对比 ▾）：              │ │',
  '│                                                 │ │  + [第4节] 改 operations-settings 必同步 admin.html│ │',
  '│ 🔀 跨模块专题                                    │ │  ~ [第3节] 保存队列失败重试上限由 3 次改为 1 次    │ │',
  '│   └─ [链路] 消息从 UI 到 Agent 全链路  [fresh]  │ │                                                   │ │',
  '│                                                 │ │ 半自动档：[ ✓ 通过 ] [ 编辑 ] [ ✕ 拒绝不再提同类 ] │ │',
  '│ ⚖️ 关键决策                                      │ │ 懒人档：  ✓ 已自动生效（2分钟前） [ ↩ 撤回上一版 ]  │ │',
  '│   └─ daemon 独占进程边界               [fresh]  │ └───────────────────────────────────────────────────┘ │',
  '└─────────────────────────────────────────────────┴─────────────────────────────────────────────────────┘'
].join('\n')

describe('markdown-box-diagram', () => {
  it('computes exact East-Asian and emoji grapheme widths without misclassifying arrows or checkmarks', () => {
    expect(graphemeDisplayWidth('a')).toBe(1)
    expect(graphemeDisplayWidth('│')).toBe(1)
    expect(graphemeDisplayWidth('✓')).toBe(1)
    expect(graphemeDisplayWidth('✕')).toBe(1)
    expect(graphemeDisplayWidth('↩')).toBe(1)
    expect(graphemeDisplayWidth('▸')).toBe(1)
    expect(graphemeDisplayWidth('中')).toBe(2)
    expect(graphemeDisplayWidth('（')).toBe(2)
    expect(graphemeDisplayWidth('📌')).toBe(2)
    expect(graphemeDisplayWidth('🗂️')).toBe(2)
    expect(graphemeDisplayWidth('⚖️')).toBe(2)
    expect(graphemeDisplayWidth('🔄')).toBe(2)
  })

  it('detects framed Unicode box diagrams across plain/text fences and ignores code and file trees', () => {
    expect(isBoxDiagram(null, SIMPLE_BOX)).toBe(true)
    expect(isBoxDiagram('text', TWO_COLUMN_CJK_WIREFRAME)).toBe(true)
    expect(isBoxDiagram('TXT', '╭──────╮\n│ API  │\n╰──────╯')).toBe(true)
    expect(isBoxDiagram('ascii', '╔══════╗\n║ Core ║\n╚══════╝')).toBe(true)

    // Code languages must never be converted even when strings contain box characters.
    expect(isBoxDiagram('ts', SIMPLE_BOX)).toBe(false)
    expect(isBoxDiagram('bash', SIMPLE_BOX)).toBe(false)
    expect(isBoxDiagram('json', SIMPLE_BOX)).toBe(false)

    // Simple directory trees (no closing box corners) stay plain code blocks.
    const fileTree = [
      'ANTUMI_HOME/wikis/',
      '├── wiki.sqlite       # index database',
      '└── <repoKeyHash>/',
      '    ├── MAP.md        # catalog',
      '    └── modules/core.md'
    ].join('\n')
    expect(isBoxDiagram('text', fileTree)).toBe(false)
    expect(isBoxDiagram(null, fileTree)).toBe(false)

    // Short / prose snippets and oversized inputs stay plain code blocks.
    expect(isBoxDiagram('text', '┌──┐\n└──┘')).toBe(false)
    expect(isBoxDiagram('text', 'hello ──── world\nsecond line\nthird line')).toBe(false)
    expect(isBoxDiagram('text', `${SIMPLE_BOX}\n`.repeat(50))).toBe(false)

    // Plain terminal tables rendered as box grids stay plain code blocks, not diagrams.
    const table = [
      '┌───────┬───────┐',
      '│ name  │ age   │',
      '├───────┼───────┤',
      '│ alice │ 30    │',
      '└───────┴───────┘'
    ].join('\n')
    expect(isBoxDiagram('text', table)).toBe(false)
    expect(isBoxDiagram(null, table)).toBe(false)
    const doubleTable = [
      '╔═══╦═══╗',
      '║ a ║ b ║',
      '║ c ║ d ║',
      '╚═══╩═══╝'
    ].join('\n')
    expect(isBoxDiagram('text', doubleTable)).toBe(false)
    // An indented table (e.g. under a list item) is still a table.
    expect(isBoxDiagram('text', table.split('\n').map((line) => `   ${line}`).join('\n'))).toBe(false)
    // CJK or emoji make a table's walls drift in a monospace font, so it is drawn aligned.
    const cjkTable = [
      '┌──────┬──────┐',
      '│ 名称 │ 状态 │',
      '├──────┼──────┤',
      '│ 服务 │ 正常 │',
      '└──────┴──────┘'
    ].join('\n')
    expect(isBoxDiagram('text', cjkTable)).toBe(true)

    // A diagram with multiple separate boxes or content outside a grid is still rendered.
    const sideBySideBoxes = [
      '┌──────┐       ┌──────┐',
      '│  A   │ ───►  │  B   │',
      '└──────┘       └──────┘'
    ].join('\n')
    expect(isBoxDiagram('text', sideBySideBoxes)).toBe(true)
  })

  it('snaps jittery CJK/emoji vertical walls into razor-straight columns with right-aligned badges', () => {
    const rendered = renderBoxDiagramSvg(TWO_COLUMN_CJK_WIREFRAME)
    expect(rendered).not.toBeNull()
    expect(rendered!.width).toBeGreaterThan(700)
    expect(rendered!.height).toBeGreaterThan(350)

    // Extract vertical <line x1="X" ... x2="X" .../> positions from the strokes layer.
    const verticalXs = new Map<string, number>()
    for (const match of rendered!.svg.matchAll(/<line x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)" y2="[\d.]+"/g)) {
      if (match[1] === match[2]) {
        verticalXs.set(match[1]!, (verticalXs.get(match[1]!) ?? 0) + 1)
      }
    }
    // Every single vertical wall in the entire 18-row wireframe must lie strictly on the 7 aligned columns
    // (outer left, 2 tree indents, middle divider, inner card left/right, outer right) with zero jagged drift!
    const allWallXs = [...verticalXs.keys()].map(Number).sort((a, b) => a - b)
    expect(allWallXs).toHaveLength(7)
    const majorWalls = [...verticalXs.entries()]
      .filter(([, count]) => count >= 10)
      .map(([x]) => Number(x))
      .sort((a, b) => a - b)
    expect(majorWalls).toHaveLength(5)
    expect(rendered!.width).toBeLessThan(1000)

    // Border titles keep their authored column in bold; badges are right-aligned cleanly.
    expect(rendered!.svg).toContain('font-weight="600"')
    expect(rendered!.svg).not.toContain('text-anchor="middle"')
    expect(rendered!.svg).toContain('>左侧目录树</text>')
    expect(rendered!.svg).toContain('>右侧内容/动态区</text>')
    expect(rendered!.svg).toContain('text-anchor="end"')
    expect(rendered!.svg).toContain('>[fresh]</text>')
    expect(rendered!.svg).toContain('>[minor]</text>')
  })

  it('keeps intentionally staggered ASCII boxes at their authored columns', () => {
    const rendered = renderBoxDiagramSvg([
      '┌──────────┐',
      '│ first    │',
      '└──────────┘',
      '  ┌──────────┐',
      '  │ second   │',
      '  └──────────┘'
    ].join('\n'))
    expect(rendered).not.toBeNull()

    const verticalXs = [...new Set(
      [...rendered!.svg.matchAll(/<line x1="([\d.]+)" y1="[\d.]+" x2="\1" y2="[\d.]+"/g)].map((match) => Number(match[1]))
    )].sort((a, b) => a - b)
    // Two boxes offset by two columns keep all four distinct wall columns.
    expect(verticalXs).toHaveLength(4)
    expect(verticalXs[0]).toBeCloseTo(14 + 0 * 8.4 + 4.2)
    expect(verticalXs[1]).toBeCloseTo(14 + 2 * 8.4 + 4.2)
    expect(verticalXs[2]).toBeCloseTo(14 + 11 * 8.4 + 4.2)
    expect(verticalXs[3]).toBeCloseTo(14 + 13 * 8.4 + 4.2)
  })

  it('draws left-aligned border titles at their original source column', () => {
    const rendered = renderBoxDiagramSvg([
      '┌─ project ─────────┐',
      '│ done              │',
      '└───────────────────┘'
    ].join('\n'))
    expect(rendered).not.toBeNull()
    // Title starts at column 3: PAD_X + 3 * CELL_W = 39.2.
    expect(rendered!.svg).toContain('<text x="39.2"')
    expect(rendered!.svg).toContain('>project</text>')
    expect(rendered!.svg).not.toContain('text-anchor="middle"')
  })

  it('supports rounded corners, double borders, side-by-side arrow links, and strictly escapes XML/HTML', () => {
    const rounded = renderBoxDiagramSvg('╭──────────╮\n│  <Tag>&  │\n╰──────────╯')
    expect(rounded).not.toBeNull()
    expect(rounded!.svg).toContain('<path d="M ')
    expect(rounded!.svg).toContain('&lt;Tag&gt;&amp;')
    expect(rounded!.svg).not.toContain('<Tag>')

    const doubleBox = renderBoxDiagramSvg('╔══════════╗\n║ "quoted" ║\n╚══════════╝')
    expect(doubleBox).not.toBeNull()
    expect(doubleBox!.svg).toContain('&quot;quoted&quot;')

    // Side-by-side boxes connected by an arrow keep the arrow as content instead of stretching into a box border.
    const sideBySide = renderBoxDiagramSvg([
      '┌──────┐       ┌──────┐',
      '│  A   │ ───►  │  B   │',
      '└──────┘       └──────┘'
    ].join('\n'))
    expect(sideBySide).not.toBeNull()
    expect(sideBySide!.svg).toContain('>►</text>')
    expect(sideBySide!.svg).toContain('>A</text>')
    expect(sideBySide!.svg).toContain('>B</text>')

    // XSS payloads in diagram text are always escaped.
    const xss = renderBoxDiagramSvg('┌───────────────────────┐\n│ <script>alert(1)</script> │\n└───────────────────────┘')
    expect(xss).not.toBeNull()
    expect(xss!.svg).not.toContain('<script')
    expect(xss!.svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })
})
