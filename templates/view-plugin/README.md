# Antumi 视图插件模板：改动文件

一个能用的小插件：在状态栏多一个「改动文件」面板，跟随你正在看的任务，按状态（新增、未跟踪、修改、重命名、删除）列出它改了哪些文件，带各组的数目；再多一张概览卡片，数一数有几个任务在等评审。它示范了插件界面的几个部分：

- **面板**：`manifest.json` 的 `contributes.views` 声明一个 `slot: "panel"` 的声明式视图。后台的视图函数收到 `target`（正在看的任务或对话），返回一棵节点树（`stat`、`section`、`list`、`detail`、`actions`），由 Antumi 用自己的组件画出来，插件不写界面代码。
- **概览卡片**：`slot: "overview"` 没有 `target`，函数只能读全局的东西，这里用 `tasks.list` 数评审中的任务。
- **按钮**：`actions` 节点里的按钮运行 `contributes.commands` 里声明过的命令，命令从 `args.target` 拿到任务，用 `ui.setBadge` 把文件数标在任务上（`ui.setBadge` 不需要权限，但目标得是插件读得到的任务）。
- **限制**：一个列表最多 100 项、整棵树最多 64 KB。这里一共只列前 100 个文件，其余用一行字说明数目；Antumi 每个项目最多给 500 个文件，被截断时数目后面加 `+`，并写明是下限。
- **对话**：面板也能跟随对话，这时列出的是尚未提交的改动，不提供徽标按钮（插件没有读对话的权限，不能标）。

访问清单是如实的：`workspace:read`（只读文件名和行数，不读内容）和 `tasks:read`（数评审中的任务、给任务标徽标）；不联网，不读写本机文件。

## 文件

- `manifest.json`：两个视图、一个命令、访问清单。
- `src/changes.ts`：把改动按状态分组、数文件，不依赖 Antumi。
- `src/handlers.ts`：两个视图函数和徽标命令。
- `src/language.ts`：按界面语言选中文或英文。
- `src/handlers.test.ts`：用假宿主测分组、100 项上限、截断说明、徽标命令，并让 SDK 的运行时按 Antumi 自己的规则检查整棵树。

## 使用

```sh
git clone https://github.com/flyhero/antumi.git
# 复制模板和许可证，SDK 从 npm 安装（@antumi/plugin-sdk）
cp -R antumi/templates/view-plugin my-plugin && cd my-plugin
cp ../antumi/LICENSE .
npm install
npm run check
```

首次安装生成的 package-lock.json 一起提交，CI 用 `npm ci`。

`npm run check` 依次做类型检查、测试（假宿主，不需要 Antumi 运行）和打包，得到 `dist/plugin/` 和带版本号的 ZIP。SDK 的更多说明见 [插件开发指南](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md)。

## 本地试一下

1. 打开「设置 → 插件」，点「从其他位置安装」一行的「安装」，来源选「本地目录或 ZIP」，路径填 `dist/plugin/` 的完整路径（或点「选择目录」；ZIP 点「选择 ZIP」），勾上「我信任这个插件及其来源」，点「安装插件」，在确认框里看过它要的访问权限后点「安装」。
2. 打开一个改过文件的任务（任务的项目要是 git 仓库）。点窗口底部状态栏里的「改动文件」（一个框着「改」字的按钮，位置够时后面写着标题；状态栏收起成图标时在标题栏里），面板就出现在右侧，分组列出文件，上方是文件数和项目数。
3. 面板里点「把文件数标在任务上」，任务上出现「N 个文件」的徽标，并提示已标上；任务没有改动时会清除徽标。
4. 打开「总览」，切到「统计」，滚到最下面，那里有「待评审」卡片：把一个任务移到「评审」，数字加一。
5. 改一个文件，重新打开面板，看列表变化；改了 `src/` 后重新 `npm run check`，再安装一次即可。

## 改成你自己的

- 改 `manifest.json` 的插件 ID、名称和版本（`package.json` 的版本要相同），`engines.antumi` 写成你验证过、带这些功能的 Antumi 版本范围。
- 要换成别的数据，改 `src/handlers.ts` 里视图函数调用的宿主方法，并在访问清单里加上对应权限和理由；清单里没有的权限，宿主会拒绝。
- 面板的内容由视图函数现算。要在事件或命令里通知客户端重新取，调用 `host.call('ui.refresh', { view: 'changes' })`（不需要权限）。
