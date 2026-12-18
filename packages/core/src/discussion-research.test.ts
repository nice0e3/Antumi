import { describe, expect, it } from 'vitest'
import { researchAssignments } from './discussion-research'

const members = [{ id: 'a', letter: 'A', name: 'Ann' }, { id: 'b', letter: 'B', name: 'Bob Lee' }]

describe('research assignments', () => {
  it("reads the parts under the chair's 分工 line, by member name", () => {
    const text = '先按层拆。\n\n**分工：**\n- Ann：查 core 的调度\n- **bob lee**: 查协议兼容\n- Cid：汇总\n- Dan：没这个人\n\n## 其他\n- Ann：不算'
    expect([...researchAssignments(text, members)]).toEqual([['a', '查 core 的调度'], ['b', '查协议兼容']])
  })

  it('reads the parts by letter, however the letter is written', () => {
    const text = '分工：\n- A：查 core\n- **成员 B**：查协议'
    expect([...researchAssignments(text, members)]).toEqual([['a', '查 core'], ['b', '查协议']])
    expect([...researchAssignments('分工：\n- b（Bob Lee · Codex）：查协议\n- C：没这个人\n- Ab：不算', members)]).toEqual([['b', '查协议']])
  })

  it('reads a name copied with the agent in brackets after it, but not another name', () => {
    const text = '分工：\n- **Ann（Claude Code · opus）**：查 core\n- Bob Lee (Codex)：查协议\n- Ann 的同事（Codex）：不算'
    expect([...researchAssignments(text, members)]).toEqual([['a', '查 core'], ['b', '查协议']])
  })

  it('finds nothing without the line', () => {
    expect(researchAssignments('- Ann：查 core', members).size).toBe(0)
  })
})
