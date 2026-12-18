# 事项自动化：下一步的实施计划

> 状态：叫法、运行中对账、问答回路和下游回流已完成（2026-12-02）；下游回流里手动导入的任务留待后续。设计和取舍见 [SOURCE-AUTOMATION.md](SOURCE-AUTOMATION.md)，已实现的流程见 [SOURCE-AUTO-INVESTIGATION.md](SOURCE-AUTO-INVESTIGATION.md)。

先统一叫法，再补三个断点，按这个顺序做：**运行中对账 → 问答回路 → 下游回流**。对账最小，而且后两期在唤醒和返工之前都要先对账；回流要用到问答回路给评论加的作者 ID。

三期都不改「一个事项 = 一条会话 + 一个任务」：提问、回复、返工都发生在原会话和原任务上。

## 共同约束

- **只加可选字段。** `AutoInvestigationStatus`、`SourceFixInfo.state`、`SourceWriteTrigger`、`SourceWrite.origin` 都不加新值：旧客户端按枚举解析通知，旧 core 启动时解析所有未完成的 `source_writes`，认不出新值就起不来。新的等待原因用已有的 `waiting-user` 加 `reason` 或可选字段表达。
- **判定是纯函数。** 「该不该停」「这条评论唤不唤醒」「打回后做什么」各是一个纯函数，带表格测试；服务只负责取事实、调函数、执行结果。
- **core 自己停 Agent 不算用户接手。** 用户点停止是在 RPC 入口记为接手的（`takeover(id, 'user-stopped')`），自动推进就此结束。对账停下的运行要能继续，所以直接调会话服务，不经过那个入口。
- **每一步都留记录。** 新表 `source_run_events(id, run_id, at, kind, detail)` 只追加，三期共用，供时间线和排错。旧 core 不读它。
- **能力标记。** `source-run-reconcile`、`source-tracker-questions`、`source-rework`；新增的 RPC 都不开放给手机。
- 每期的最后一个提交带 `CHANGELOG.md` 的一行。

## 零、叫法

事项不只是缺陷：界面、发给 Agent 的说明和文档里，阶段名从「排查」「修复」改成「分析」「执行」（对照表见 SOURCE-AUTOMATION.md 的「叫法」）。单独一个提交，先于三期，后面新增的文案直接用新词。

- 只改用户和 Agent 看得到的文字；类名、能力标记、状态值、RPC 方法不动。
- 收件箱里手动的「会话排查」一起改成「会话分析」。
- 聊天里回复「开始执行」能确认方案，「开始修复」继续有效。
- 确实在说缺陷的句子保留「修复」，例如交付检查失败后让 Agent 修复、默认提示词里缺陷那一行。
- `CHANGELOG.md` 已发布的条目不改。
- 手动「会话分析」的步骤和默认提示词按事项类型写：缺陷、需求（含新功能和平台上的任务）、PR，分不清的只给结论。默认仍只有缺陷进入执行。

状态：已完成（2026-12-01）。

## 一、运行中对账

**目标。** 事项在 Agent 工作时被别人关闭或改派走，Agent 停下，用户知道原因，worktree 还在。

**范围。** 进行中的分析（`running`）和进行中的执行（`working`、`checking`、`opening-pr`）。来源没有回写能力时取不到事实，不对账。

**做法。**

1. 领取分析和提交执行方案时，把当时的事实记在记录上：状态类别、归属结论、处理人 ID（`startFacts`，可选字段）。
2. 每个进行中的运行最多 5 分钟取一次事实，走现有的 `prepare(run)`，受来源实例的并发上限约束。
3. 纯函数 `reconcile(start, now)` 返回 `continue` 或 `stop(原因)`：
   - 现在是完成类状态，起点不是：停，「事项已被完成或关闭」。
   - 起点归属是 `sole` 或 `shared`，现在是 `other`：停，「事项已改派给 X」。
   - 起点就是 `other`、`unassigned` 或 `unknown`：归属不作为停的理由。
   - 取事实失败：继续。
4. 停：结束当前回合，记录转 `waiting-user`，原因写进 `message` 和事件日志，发通知。任务不废弃。
5. 用户点「继续」：把当前事实存为新的起点，恢复自动推进。

**改动。**

- protocol：`AutoInvestigationRun`、`SourceFixInfo` 加可选的停止原因；能力标记。
- core：新文件 `source-run-reconcile.ts`（纯函数和节流）；`source-investigation-service.ts` 的 `observe`、`source-fix-service.ts` 的 `advance` 各调一次；`source-investigation-store.ts` 加事件表。
- desktop：会话和任务的来源区块显示停止原因和「继续」。

**提交。** ① 纯函数和测试 ② 起点事实和事件表 ③ 接进两个服务 ④ 桌面显示和「继续」。

状态：已完成（2026-12-02），行为见 SOURCE-AUTO-INVESTIGATION.md 的「运行中对账」。和上面的计划不同处，以实现为准：

- 取事实不走 `prepare(run)`：它还会拉一遍事项原文。两个阶段都只调插件的 `transitions`，入口是 `SourceRunChecks`（`source-run-reconcile.ts`），在 `main.ts` 里建一个两阶段共用，节流和每实例 2 个并发都在里面。
- 分析的起点不是领取那一刻，而是开始运行后第一次读到的事实（读不到五分钟后再读）。执行的起点是提交方案时 `prepare(run)` 已经读到的事实。
- 停下的原因：分析记录是 `reason: 'issue-changed'`（`SOURCE_RUN_STOPPED`）加 `message`；执行记录是 `waiting-user` 加 `message`。两者都加可选的 `stop { cause, assignee?, at }`，`cause` 是字符串（现在只有 `done`、`reassigned`），不是枚举，后两期加新原因时这一版客户端也能解析。`sourceRunStop(run)` 找出一条运行在哪个阶段停着。
- 停下先存记录再结束回合；执行服务里，停下之后任何早先开始的步骤写记录都会被拒（`update` 的守卫），检查和推送因此在半路停住。
- 新增两个 RPC：`sources.autoInvestigation { id }` 取一条运行给来源区块显示，`sources.continueAutoInvestigation { id }` 继续，按停在哪个阶段分给 `SourceInvestigationService.proceed` 或 `SourceFixService.proceed`。
- 续跑指令的引用是 `source-continue:<记录ID>:<停下时间>`，存在记录的 `continueRef` 上；只有被打断了回合（`interrupted`）的才发。分析服务在指令送达前不把空闲当作分析完成，重启后补发；执行服务在 `advance` 里补发。
- core 自己停回合用 `turn-stop.ts` 的 `stopTurn`，和用户停止 Agent 共用（连同委派出去的子 Agent 调用和团队运行）；`main.ts` 的 `stopSourceRunTurn` 在它之外等回合结束（`conversations.settled`）、取消之前排好的用量上限续跑，不记接手。两个服务把进行中的停止留在内存里，`proceed` 先等它；进程已退出就经依赖 `resume` 恢复会话（分析 `conversations.continue`，执行 `TaskService.resumeChat`）。停着时 `sourceRunHalted`（两个服务的 `halted`）挡住委派结果投递和新的用量上限续跑。续跑指令经 `sendSourceRunMessage` 发，回执用 `sourceRunSent` 判断（`submitted`、`uncertain`、`queued` 算已发）。
- 事件的 `kind` 取值在 `SOURCE_RUN_EVENT`（`source-run-events.ts`）：`start-facts`、`reconcile-stopped`、`user-continued`；`detail` 是 JSON，带 `stage: 'analysis' | 'execution'`。
- 通知由桌面端发：收到停下的运行时发一条系统通知，同一次停下只发一次。手机推送没有做。

## 二、问答回路

**目标。** Agent 缺信息时，问题出现在事项上并 @报告人；对的人回复后，原会话自己接着跑。

**开关。** 每个来源一个「缺信息时在事项上提问」，默认关。关着时和现在一样转「需要你」。

**做法。**

1. **提问。** `source_report` 存下 `needs_input` 和 `question`，且回合结束：`SourceWriteback.ask(target, question)` 排进该事项的串行队列，现取事实，过守卫（`other` 不问），打码，发评论。评论的记录用可选字段标明是提问，不加触发类型。演练模式只记录。
2. **记账。** 新表 `source_questions`：对象、周期、评论 ID、提问时间、截止时间、预先生成的投递请求 ID、状态（已问、已答、过期、取消）。请求 ID 提问时就定下，重启后重发还是同一批。
3. **等待。** 分析记录转 `waiting-user`，原因 `tracker-reply`，让出自动名额；执行记录转 `waiting-user` 加 `awaitsReply`。
4. **快轮询。** `SourceUpdates` 加一个 2 分钟的定时，只刷新有未答问题的事项，沿用全局 4 个、每实例 2 个的并发上限。
5. **唤醒判定。** 纯函数 `wakes(comment, question, policy)`：在提问之后；不是 Antumi 自己发的；作者不是机器人；作者 ID 是报告人、被点名的人或白名单里的人。评论没有作者 ID（旧插件）时不唤醒，界面提示「有回复」，由用户点。
6. **续跑。** 先对账，再用记下的请求 ID 调 `SourceUpdates.send`，把到这条为止没交过的评论一批送回原会话。确认送达后问题标为已答，记录回到进行中。权限不变。
7. **上限。** 每周期 3 问，第 4 次转「需要你」；72 小时没有唤醒的回复，标过期并转「需要你」。
8. **结果不明的评论。** 下一次评论同步时按「作者是我、正文一致、时间在发送之后」找它：找到就补记评论 ID，找不到再发一次。
9. **用户接手。** 用户在会话里自己发消息，未答的问题标为取消；之后的回复照常同步，不唤醒。

**改动。**

- protocol：`SourceComment` 加 `authorId?`、`bot?`；`WritebackOptions` 加提问开关和白名单；`SourceWrite` 加可选的用途标记。
- 插件（antumi-plugins，SDK 小版本）：GitHub、Jira、Linear、TAPD 的评论带作者 ID 和是否机器人；`comment` 接受可选的 `mentions`，不认识的插件按纯文本发名字。禅道不做。
- core：新文件 `source-question.ts`（纯函数）、`source-question-store.ts`；`source-writeback.ts` 加 `ask`；`source-updates.ts` 加快轮询和自动投递；两个服务加等待原因；`unattended()` 把等回复算作仍在自动处理。
- desktop：来源设置里的开关和白名单；来源区块显示「已在事项上提问，等 X 回复」和评论链接；收件箱加「等回复」。

**提交。** ① 协议字段和 `wakes` 测试 ② 问题表和 `ask` ③ 快轮询和自动投递 ④ 两个服务的等待与续跑 ⑤ 结果不明的读回核实 ⑥ 设置和显示 ⑦ 插件（另一个仓库）。

状态：已实现（2026-12-02），行为见 SOURCE-AUTO-INVESTIGATION.md 的「在事项上提问」。⑦ 这次只做了 SDK 0.8.0（本仓库），各平台插件还没接。和上面的计划不同处，以实现为准：

- 开关和白名单是 `writebackOptions.askOnIssue`、`responders`（可选字段，旧客户端保存时 core 保留原值）；评论行上的「允许此人的回复唤醒 Agent」走新 RPC `sources.allowReplies`。
- 提问评论的回写记录用已有的 `trigger: 'manual'`、`origin: 'report'`，加可选的 `purpose: 'question'`（字符串）；插件写提及时记录上另存 `mentions`，手动重试也带上。
- 问不出的原因除了开关、禅道、演练、`other`，还有「报告人就是当前账号」「报告人未知且白名单为空」「连续 3 次读不到事项」。分析阶段问不出、第 4 问和过期都把分析记录转为已完成（`reason` 写 `question-not-asked`、`reply-expired`，`message` 写原因），和以前 `needs_input` 的结局一样留着待办任务，不另开一种等待；执行阶段转 `waiting-user` 写明原因。`blocked` 只在开关打开时带上 `blocker` 原因。
- 纯函数在 `source-question.ts`（`wakes`、`replies`、`askable`、`postedQuestion`），表在 `source-question-store.ts`；两个服务共用的推进在 `source-question-loop.ts`（`SourceQuestionLoop`：发评论、算唤醒、过期、投递、核实），服务只做各自记录的状态变化。
- 唤醒前对账发现事项已关闭或改派，按第一期停下，问题挂起（状态 `held`）并保留那条回复；用户点「继续」时用原来的请求 ID 补投，Agent 带着答案接着做；用户接手则问题取消。
- 结果不明的提问在之后的同步里按「作者、正文（归一化后）、发送前一分钟之后」找，发送失败 2 分钟后开始的完整同步连续两次找不到才补发，补发同样过守卫和演练模式；`SourceUpdates` 同步完成时告诉问题循环（`setQuestions`），快轮询也经它拿要读的事项。
- 过期的通知由桌面端发，和停下的通知同一条路径，同一个问题只发一次。手机推送没有做。
- 顺带修了 `SourceInvestigationService.tick()` 在一轮结束、`ticking` 清空之前请求的重跑会丢的问题；`SourceFixService.tick()` 照此加了重跑标记。
- 代码审查后补的（同日）：执行阶段 `fixAllowed` 分三态，来源暂时读不到时只跳过本轮，不取消等待、不交出；发评论前来源没连上算一次失败，隔 1、5 分钟再试，提问也受截止时间约束；投递失败隔 1、5、15 分钟重试，第 4 次或到截止转给用户（问题状态 `undelivered`），`held` 的批次放行、撤下的重发，只有含那条回复的批次算送达；唤醒前读不到事实这一轮不投；自动投递只带能唤醒的人的图片；没声明 `commentMentions` 的插件写「致 名字：」，正文里的 @ 插零宽空格；过期由问题循环每 5 分钟自己扫，报告被改写时取消旧问题；提问评论 ID 已知时等它同步回来再按平台时间判回复；`source_questions` 读不出的行跳过，同步定时器不再因此让 core 退出；「允许此人的回复唤醒 Agent」先确认，设置页的草稿不覆盖新加的人。`SourceUpdates.send` 的第四个参数改为选项 `{ intro, images }`，另有 `delivered(target, commentId)`。

## 三、下游回流

**目标。** 交接之后被打回、PR 被要求修改或检查变红，原任务自己返工；别人把事情做完，任务自己收尾。

**范围。** 事项自动化进入执行的任务。手动导入的任务只提示「事项被打回」，由用户点继续。

**做法。**

1. **记下交接。** 提测规则写成功时，在执行记录上记交接后的状态和类别、周期号（从 1 起）。
2. **观察。** 现在 `ready` 是终态，`pass()` 直接跳过；加一轮只看 `ready` 记录的检查，随来源同步（15 分钟）触发，取事项事实和 PR 状态。
3. **判定。** 纯函数 `decide(record, facts, pulls)`：

   | 看到的（按顺序，第一条成立的生效） | 做什么 |
   |---|---|
   | 进了完成类，不是 Antumi 自己写入的结果：交接时不是完成类的，现在归别人；交接时已是完成类的，状态变了（按状态 ID） | 别人完成：任务自动验收，运行结束 |
   | 进了完成类，但归我、无人处理、读不出归属，或就是 Antumi 写入的结果 | 当作又一次交接，重记基线 |
   | 状态类别退回，或交接时归别人、现在归我且没完成；并且现在归我 | 新周期：`TaskService.resumeChat`，先同步评论，再把还没交给 Agent 的评论交回原会话；周期数到 3 转「需要你」 |
   | 状态类别退回，不归我 | 只通知 |
   | 交接时不归别人，之后改派给别人，状态没退回 | 基线的归属改成别人，继续观察 |
   | 每个可写项目都有已合并的 PR | 没有事项基线：自动验收；有基线：只记事件，继续观察 |
   | 当前 head 的检查失败（取消、待批准不算），或仓库协作者要求修改 | `PullRequestService.handoff`；同一个 PR 已交回 3 次转「需要你」 |
   | 仓库外的人要求修改 | 只通知，可手动交回 |
   | 同类别内换状态，归属不变 | 只记事件 |

   这一轮读事项失败什么都不做；要按 PR 动手而这一轮没读过事项，先现读一次。Antumi 每落定一次状态写入就重读基线；交接 30 天后不再跟进。完整的说明见 SOURCE-AUTO-INVESTIGATION.md 的「交接之后」。

4. **返工。** 回到进行中不算「开始执行」，不重发开始规则；做完再过交付关卡，再触发一次提测规则。这两点现有代码已经如此（`intentFor`）。
5. **PR 交回去重。** 按 PR 和提交 SHA 记已交回的检查和评审，同一次失败不重发。提示里要求先分清失败是不是这个分支造成的。
6. **自动验收。** 需要一条由系统把待验收改为已完成的路径（现在只有用户能改）。这样完成的任务不触发「由我关闭」规则。

**改动。**

- core：新文件 `source-rework.ts`（纯函数）；`source-fix-service.ts` 加 `ready` 的观察和周期；`source-fix-store.ts` 加交接事实和周期；`pull-request-store.ts` 加已交回记录；`task-service.ts` 加系统验收的入口。
- desktop：收件箱的「自动处理」视图（处理中、等回复、需要你、已交接）；任务上显示第几个周期和打回原因。

**提交。** ① `decide` 和测试 ② 交接事实和周期 ③ 打回返工 ④ PR 自动交回和去重 ⑤ 自动验收 ⑥ 「自动处理」视图。

状态：已实现（2026-12-02），行为见 SOURCE-AUTO-INVESTIGATION.md 的「交接之后」。和上面的计划不同处，以实现为准：

- **范围。** 只管事项自动化进入执行、已经交付的任务。手动导入的任务这一期不看，被打回时的提示留待后续。跟随「自动开始执行」：关掉不看，打开接着看；演练模式不返工、不自动验收、不交回 PR。
- **交接基线**不在提测规则「写成功」时记，而在任务进待验收、该任务的回写意图全部落定（发出或放弃）之后现读一次（`SourceWriteback.settled`）：规则可能没配、被守卫跳过，平台也可能自动改派。基线存在执行记录的 `handoff` 上，周期号 `cycle`。读不到下一轮再读；来源没有回写能力时没有基线，只看 PR。这个任务之后每落定一次状态写入（规则重试、手动改状态，`SourceWriteback.lastStatusWrite`），基线清掉重读。
- **判定**是 `decide`（`source-rework.ts`），输入基线、现在的事实、上一轮看到的事实（同一件事只通知一次）、PR、是否每个可写项目都已合并（`checkAcceptOnMerge`）、周期号、交回记录、多人归属选项和 Antumi 最近一次写入落下的状态。上面的表已按实现改写，相对最初的计划改动的是：
  - 「回到我」：状态类别退回且现在归我，或交接时在别人手里（`other`）、现在归我且不是完成类。交接时无人处理、多人共有或读不出归属，之后分到我手里，不算。
  - 「别人完成」：现在是完成类、不是 Antumi 自己写入的结果，并且交接时不是完成类的现在归别人（`other`），交接时已是完成类的状态变了（有状态 ID 比 ID）。完成类但归我、无人处理或读不出归属，当作又一次交接，重记基线。
  - 「PR 全部合并」：只有没有基线（来源说不出事项）时才自动验收；有基线时只记事件、继续观察。
  - 「改派给别人」：不结束观察，只把基线的归属改成别人。
  - PR 评审：只有仓库 OWNER、MEMBER、COLLABORATOR 的要求修改才自动交回，其他人的只通知；`cancelled`、`action_required` 的检查不算失败。
  - 同类别内换状态只记事件。这一轮读事项失败什么都不做，PR 也不看；要按 PR 动手而这一轮没读过事项，先现读一次。交接 30 天后结束观察。
- **周期上限**按表里的写法：已经是第 3 个周期又被打回就转「需要你」，也就是最多返工两轮（第 2、3 个周期），第三次打回转人工。
- **返工的投递**：要发给 Agent 的一步（引用、请求 ID、打回的状态和时间）先存在执行记录的 `reopen` 上，再让任务从待验收回到进行中、先同步一次事项评论、再送评论，送过就清掉；重启时同一引用、同一请求 ID 再试，不会重复。Agent 名额满或启动中只等不计次，其余失败按 1、5、15 分钟退避，第 4 次转「需要你」。评论里的图片不附上（谁都能在事项上评论），只写有几张。投递在 `source-fix-reopen.ts`，`main.ts` 和测试共用。
- **交付推送**：发现 `main.ts` 的 `deliver` 遇到已有 PR 只记链接不推送，返工的提交到不了 PR。改为有新提交就先现取 PR 状态（`PullRequestService.push`）：开着就推；取不到下一轮再试；关闭或合并了就从任务分支另开一个 PR，开不了转人工；`deliver` 移到 `source-fix-delivery.ts` 带测试。PR 交回轮次推送前再对比一次交接基线，期间被打回就转返工。
- **PR 交回去重**：没有放在 `pull-request-store.ts`，交回记录（每个 PR 的次数、交回过的检查和评审）在执行记录的 `handbacks` 上，和周期一起随运行走。检查按「head SHA + 检查 ID」去重，head 上的检查全部跑完才交回；评审按评审 ID 去重、不看 head：一条「要求修改」在 Agent 推了新提交后仍挂在 PR 上，按 head 去重会每推一次就再交回一次。PR 交回不加周期号，也不清交接基线（交接时已解决的事项推送时不能被当成「已关闭」拦下）。
- **自动验收**的入口是 `TaskService.acceptFinished`：只接受待验收的任务，存状态时不写回写意图（`save` 多了一个 `journal` 参数），状态监听照常。用户自己的「PR 合并后自动验收」设置仍走用户验收的路径，和以前一样。
- **转「需要你」和结束观察**用可选字段 `settled { cause, at, attention?, status?, assignee? }`，执行记录的 `state` 仍是 `ready`；自动验收前先存 `accepting`，崩溃后能补完。桌面端的通知用 `notice { kind, at, message }`，同一个 `at` 只通知一次，记在本地，重新连上时补告错过的；开始返工和 PR 交回也通知。
- **「自动处理」视图**放在收件箱页头下的切换里，数据是各来源 `sources.autoInvestigations` 的最近 100 条，没有新 RPC。

## 之后：自主上限

三期之后的下一项，把「哪类事项可以执行」从提示词挪到设置里（设计见 SOURCE-AUTOMATION.md 的「接单与交付关卡」）。

- 每个平台类型一档上限：只分析、出方案、开 PR、交接。和回写的类型规则放在同一页，用同一套类型。
- core 在 `source_task_create` 和交付前各校验一次，超出上限的一步不做并说明原因。
- 升级时按来源现有的「自动开始执行」换算，行为不变；「自动开始执行」开关随后下线。
- 默认提示词删掉「不新建任务」的几句，只留每类事项怎么分析。

在它做出来之前，默认提示词是唯一的约束：只有缺陷提交执行方案，需求、PR 和分不清类型的只给结论。

## 要先定的

1. **自动验收后要不要跳过「由我关闭」规则。** 计划里是跳过。
2. **对账停下后，任务留在进行中还是提示废弃。** 计划里是留着，由用户决定。
3. **平台提问默认关。** 开了之后每周期 3 问、72 小时过期，两个数要不要做成可配。已定：默认关，两个数是常量。
4. **返工是否跟随「自动开始执行」。** 计划里是跟随，不另设开关。

## 验证

- 每期：`pnpm typecheck && pnpm test`，桌面有改动再加 `pnpm build`。
- 走真流程：用假的来源插件（工作流、评论、处理人都存在一个 JSON 文件里）和一次性的 `ANTUMI_HOME`，小模型跑通。三期各自要演的场景：
  - 对账：Agent 工作时把事项改成已关闭、改派给别人；断网时不停。
  - 问答：报告人回复后续跑；路人回复不唤醒；机器人回复不唤醒；重启后不重复提问；第 4 问转人工。
  - 回流：打回并指回给我后返工再提测；打回但指给别人不动；PR 合并后自动验收；检查连续失败 3 次转人工。
- 真实账号上的确认仍按各插件 README 里列的待确认项逐个做。
