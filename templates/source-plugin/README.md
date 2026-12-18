# Antumi 来源插件模板

复制到独立仓库，修改 package.json 的包名、manifest.json 的插件 ID/来源 ID/名称，以及 src/source.ts 的来源 ID。设置字段在 manifest 中声明。完整的接口说明、本地验证、GitHub Release 分发和推荐申请见 [插件开发指南](https://github.com/flyhero/antumi/blob/main/docs/PLUGINS.md)。

要求 Node >=22.13。SDK 是 npm 上的 `@antumi/plugin-sdk`，package.json 已经依赖它：

```sh
git clone https://github.com/flyhero/antumi.git
# 复制模板，SDK 从 npm 安装（@antumi/plugin-sdk）
cp -R antumi/templates/source-plugin my-plugin && cd my-plugin
npm install
npm run check
```

首次安装生成的 package-lock.json 一起提交，CI 用 `npm ci`。

发布前将 engines.antumi 改为实际验证过的宿主版本范围。

构建生成 dist/plugin/manifest.json、dist/plugin/main.mjs 和 dist 下带版本号的 ZIP，ZIP 根目录直接包含前两个文件。可在 Antumi「设置 → 插件」安装 dist/plugin 目录或 ZIP；GitHub Release 的 ZIP 也可以按 owner/repository 安装。CI 只验证并上传构建产物，不自动创建 Release。

manifest.json 已带 name、description 和 access。模板只返回演示数据，不联网，所以访问清单是空的；接入真实平台后，把代码会访问的站点写进 access.network（站点地址由用户在设置里填写时，再加 "networkFromSettings": true），用到文件或外部程序时写进 files 和 processes，每一项都要与代码一致。更新时多要求访问会让用户再确认一次。

实现 SourcePlugin 的登录、列表和详情方法，网络请求必须接收 signal；不要把 Token 放进设置、原文快照或日志。API 地址字段声明 bindsCredential: true。stdout 只供 SDK 通信使用。
