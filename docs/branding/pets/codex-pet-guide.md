# Codex Pet 资源导入与创作说明

除 Antumi 原生格式外，Antumi 支持直接导入与运行符合 **Codex Pet V1 / V2** 规范的图集宠物，并支持从 **Petdex** 社区浏览、预览和一键安装。原生宠物格式与骨骼配准能力继续完整保留，两种格式互不覆盖。

## 1. 支持的导入方式

在 **设置 → Pet · 宠物 → 我的宠物** 中可以使用以下方式：

- **导入 ZIP 包**：选择包含 `pet.json` 与 `spritesheet.webp` 的压缩包（支持根目录平铺或单层目录包裹），同样支持直接导入符合规范的 Antumi 原生 ZIP。
- **导入本地文件夹**：选择包含 `pet.json` 与 `spritesheet.webp`（或 Antumi 原生 `manifest.json` 及图集）的目录。
- **扫描本机 Codex 宠物**：自动只读检查 `CODEX_HOME/pets`、用户目录下的 `.codex/pets` 及本机常见安装目录，发现后可一键导入。导入时仅将所需文件复制到 Antumi 自身资源目录，不会修改或删除 Codex 原始文件。
- **社区宠物（Petdex）**：在 **社区宠物** 标签页搜索、按分类与风格筛选、预览动画并一键安装；安装后资源保存在本地，离线时仍可正常使用。

## 2. Codex Pet V1 / V2 资源规范

每个 Codex 宠物包至少包含 `spritesheet.webp`（静态透明背景 WebP，不支持动图 WebP）与 `pet.json`：

```json
{
  "id": "my-pet",
  "displayName": "My Pet",
  "description": "An animated coding companion",
  "spritesheetPath": "spritesheet.webp",
  "spriteVersionNumber": 2
}
```

### 图集规格（8 列，单格基准 192 × 208 px）

| 版本 | 网格 | 标准分辨率 | 说明 |
|---|---|---|---|
| **V1**（`spriteVersionNumber: 1` 或省略） | 8 列 × 9 行 | `1536 × 1872` | 9 个基础动作状态行 |
| **V2**（`spriteVersionNumber: 2`） | 8 列 × 11 行 | `1536 × 2288` | 9 个基础动作行 + 第 9–10 行 16 方向注视跟踪 |

各行动作与帧数对应如下（未使用的列保持完全透明）：

| 行号 | 状态 | 帧数 | 在 Antumi 中的用途 |
|---|---|---|---|
| 0 | `idle` | 6 | 待机、坐下与打盹回退姿态 |
| 1 | `running-right` | 8 | 向右行走 / 冲刺 |
| 2 | `running-left` | 8 | 向左行走（使用原画左行帧，避免不对称细节被错误镜像） |
| 3 | `waving` | 4 | 挥手打招呼 |
| 4 | `jumping` | 5 | 跳跃庆祝、拖拽悬空姿态 |
| 5 | `failed` | 8 | 任务或回合执行失败 |
| 6 | `waiting` | 6 | 等待授权或等待用户输入 |
| 7 | `running` | 6 | Agent 正在思考或执行工具 |
| 8 | `review` | 6 | 查看 / 审阅待处理结果 |
| 9–10（仅 V2） | 16 方向注视 | 8 + 8 | 顺时针 16 方向（0° 起自正上方），空闲或探头时跟随鼠标视线 |

## 3. 安全与授权说明

- 外部资源包仅作为静态数据处理，Antumi 只校验并读取清单与静态 WebP 图集，不会执行资源包中的任何脚本或可执行文件。
- 单张 Codex 图集上限 8 MiB，本地 ZIP 上限 12 MiB；损坏图片、异常 ZIP、路径穿越或缺少必要文件时将拒绝导入并给出明确提示，不影响当前正在使用的宠物。
- 社区美术资源遵循各自作者与来源社区（如 Petdex）的授权约定，Antumi 不会伪造缺失的作者或授权字段，也不会将未经授权的第三方素材打包进应用。
