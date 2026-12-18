import { describe, expect, it } from 'vitest'
import { plainSnippet } from './search-snippet'

describe('a search hit in a list row', () => {
  it('drops the Markdown a row would show as marks', () => {
    expect(plainSnippet('…## 已完成 我把 **待办列表** 的排序改成了按截止日期： - 新增 `sortByDue()`，空日期排在最后…'))
      .toBe('…已完成 我把 待办列表 的排序改成了按截止日期： - 新增 sortByDue()，空日期排在最后…')
    expect(plainSnippet('见 [发布说明](https://example.com/notes) 和 ![截图](shot.png)，~~旧做法~~ __作废__')).toBe('见 发布说明 和 截图，旧做法 作废')
    expect(plainSnippet('```ts const a = 1 ```')).toBe('ts const a = 1')
    expect(plainSnippet('小结 2. 记录了 *夜间模式* 的待办，*a*')).toBe('小结 2. 记录了 夜间模式 的待办，a')
    expect(plainSnippet('## Zebra 小结 新增 `zebraSort()`，见 [说明](https://exa…')).toBe('Zebra 小结 新增 zebraSort()，见 说明…')
  })

  it('reads a table as its cells, and leaves a bar alone where there is no table', () => {
    expect(plainSnippet('…改动如下： | 文件 | 改动 | | --- | --- | | todo.js | 新增排序 | 其余不变…')).toBe('…改动如下： 文件 改动 todo.js 新增排序 其余不变…')
    expect(plainSnippet('| 左 | 右 | |:---|---:| | a | b |')).toBe('左 右 a b')
    expect(plainSnippet('运行 ls | grep foo | wc -l，或 a || b')).toBe('运行 ls | grep foo | wc -l，或 a || b')
  })

  it('leaves what is not a mark as written', () => {
    expect(plainSnippet('a - b > c，issue #12，2 * 3 * 4，snake_case_name')).toBe('a - b > c，issue #12，2 * 3 * 4，snake_case_name')
    expect(plainSnippet('list[0](1)')).toBe('list[0](1)')
    expect(plainSnippet('a*b*c，x * y，*.ts 与 *.md，list[0](1…')).toBe('a*b*c，x * y，*.ts 与 *.md，list[0](1…')
  })
})
