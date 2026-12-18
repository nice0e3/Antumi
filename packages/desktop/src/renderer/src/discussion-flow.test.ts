import { beforeEach, describe, expect, it } from 'vitest'
import { setLocale } from './i18n'
import { flowSteps, memberRole } from './discussion-flow'

beforeEach(() => setLocale('zh-CN'))

describe('discussion flow', () => {
  it('tags the chair by format, and the others where they have a part of their own', () => {
    expect([0, 1, 2].map((index) => memberRole('roundtable', index, 1))).toEqual([null, 'chair', null])
    expect([0, 1, 2].map((index) => memberRole('review', index, 0))).toEqual(['author', 'reviewer', 'reviewer'])
    expect([0, 1, 2].map((index) => memberRole('research', index, 2))).toEqual(['researcher', 'researcher', 'chair'])
    expect([0, 1, 2].map((index) => memberRole('free', index, 0))).toEqual([null, null, null])
  })

  it('draws a round table as a first round, the responses the rounds left, and the chair summing up', () => {
    expect(flowSteps('roundtable', 3, 1, 3)).toEqual([
      { members: [], text: '你提出话题' },
      { members: [0, 1, 2], text: '第 1 轮，同时发言' },
      { members: [0, 1, 2], text: '互相回应 ×2 轮' },
      { members: [1], text: '主持人总结' }
    ])
    expect(flowSteps('roundtable', 2, 0, 1).map((step) => step.text)).toEqual(['你提出话题', '第 1 轮，同时发言', '主持人总结'])
  })

  it('draws a review with its author and reviewers, counting the revisions picked', () => {
    expect(flowSteps('review', 3, 2, 4)).toEqual([
      { members: [2], text: '起草' },
      { members: [0, 1], text: '各自评审' },
      { members: [2], text: '修订，最多 4 次' },
      { members: [], text: '定稿' }
    ])
  })

  it('draws research as the chair splitting and reporting around the others', () => {
    expect(flowSteps('research', 3, 0, 3)).toEqual([
      { members: [0], text: '拆分问题' },
      { members: [1, 2], text: '各查一块' },
      { members: [0], text: '汇总报告' }
    ])
  })

  it('draws a free chat as everyone answering in turn, with no chair', () => {
    expect(flowSteps('free', 3, 1, 3)).toEqual([
      { members: [], text: '你发一条' },
      { members: [0, 1, 2], text: '随机顺序依次回答，没话说可跳过', inTurn: true },
      { members: [], text: '@ 谁 → 只有谁回答' }
    ])
  })
})
