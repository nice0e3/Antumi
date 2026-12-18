# MiniMax Code

在「设置 → 外部智能体」安装或检测 MiniMax Code。已验证 npm 包 `@minimax-ai/code@0.8.2`，需要 Node.js 22.19+（22.x）或 24 至 26。运行 `mcode login` 登录，也可以在 CLI 中配置自己的模型服务商。模型列表取自 CLI，可在设置里验证。选定项目后即可开始会话，停止后继续使用原来的会话 ID。

Antumi 通过 `mcode acp` 的标准输入输出收发消息。工具权限由进程级 `permissionMode` 配置项控制，和会话的 Default / Plan 互相独立。Antumi 默认请求 Ask，也可以选择 Auto，允许全部放行时可选 Full access。哪些工具需要询问遵循 CLI 的规则。当前未开放只读委派、定时执行和计划审批。

2026-12-03 在 Windows 上用独立的数据目录和本地模拟模型验证了新建会话、切换工具权限、读取模型、发送消息和在新进程中恢复会话。在测试配置中要求写文件前询问，分别拒绝和允许一次，确认只有获准的文件写入成功。未使用真实账号。回归样本摘自实际会话打开时的 ACP 应答，保留工具权限、会话模式和模型配置，省略会话标识等机器数据。

[官方安装与登录说明](https://github.com/MiniMax-AI/minimax-code#readme) · [ACP 配置实现](https://github.com/MiniMax-AI/minimax-code/blob/009354d/packages/tui/src/acp/control-state.ts)
