# 设计决策

本文件记录本仓库（`dsh-deltachat`）的取舍与其一行理由。它是 [`@soffits/dsh-deltachat-bot`](https://github.com/soffits/dsh-deltachat-bot) `v0.2.0` 的分支 Fork，运行时逻辑沿用上游；Fork 自身的差异在“Fork 差异”一节单列。

## DSH 版本兼容

- 运行目标随当前安装的 DSH 走：`engines.dsh` 以运行版本的预发布后缀精确保底下界（`^0.3.0-rc.1`），因为 DSH 只按这个字段判定插件是否可加载，范围写窄了会被直接跳过（旧值 `<0.3.0-0` 正是升级到 `0.3.0-rc.1` 后整包被拒的原因）。
- 0.2.2-rc.5 → 0.3.0-rc.1 的迁移只改被指南点名的表面：`sessionProjections.getProjections`（`snapshot` 已弃用/移除，保留旧分支回退）、`subagents.listDescendants`（`listChildren` 已移除，行的 `label`/`name`/`path` 作标签，年龄取活着的子会话 header）、`modelController.catalog`（模型目录从 Session 控制器搬到 `models` Remote 命名空间，保留 `sessionController.modelCatalog` 回退）。都保留旧分支，插件仍能跑 0.2.x。
- 归档判定不依赖 `workspaceRegistry.archivedSessionIds`（0.3 未公开该属性）：未知时直接调 `unarchiveSession`，它对未归档 id 是无写入的空操作，代价是一次调用而不是把已归档会话卡死。

## 基础构件

- 基于官方 `@deltachat/stdio-rpc-server` + `@deltachat/jsonrpc-client`（MPL-2.0，随 chatmail core 一起维护）。此前没有 DSH 的 Delta Chat 插件；看过的其他桥接方案（nanoclaw 的 `add-deltachat` 适配器、hermes-deltachat、deltabot-cli、dcbot-cli）面向其他宿主，或只是封装同一个库。合适的做法被采纳：`bot=1`、按中继调用 `addTransportFromQr("dcaccount:<relay>")`（来自 deltabot-cli）、IO 看门狗（来自 nanoclaw）。
- RPC server 在 `src/core.js` 里直接 spawn，而不是用 `startDeltaChat`：那个辅助函数会在子进程的 `exit`/`error` 回调里抛异常，会把整个 Host 进程带崩。意外退出会被上报，机器人以退避方式重启（5 秒起，翻倍到 5 分钟）。Host 退出时 server 也会自杀（它的 stdin 关闭）。
- 两个 `@deltachat` 包锁定在同一精确版本；Dependabot 把它们作为一个组一起升级。
- 会话处理与投递规则（`messageAnswer`、`[SILENT]`、steer、把发送记录进绑定的会话）沿用 soffits/dsh-telegram-bot，让两个聊天桥接行为一致。

## 身份

- 白名单按 OpenPGP 密钥指纹，而不是地址：Delta Chat 联系人是密钥联系人，地址会随中继迁移而变。指纹从联系人的 vCard 密钥计算（v4：SHA-1，v6：SHA-256 作用在密钥包上），并与核心显示的值核对。
- 陌生人既得不到回复，也收不到已读回执（用 `marknoticedChat` 而不是 `markseenMsgs`）；他们被记进 `state.json`，供 `dsh-deltachat status` 查看。
- 发送者行的形如 `[<白名单名字> 的消息(<聊天id>, <消息id>)]`（中文、不带指纹）：名字取自白名单，不取联系人自选的显示名，显示名会被清洗并只在不加白名单名字时兜底；指纹仍用于授权与识别身份，但不再进提示词——回复只需要聊天/消息 id，需要看密钥时用 `/id`。

## 消息

- 回答只在 `turn/end` 时发一次，由 `assistant/message` 事件汇总。不做流式：Delta Chat 里每次编辑都是一封新的加密邮件。
- Markdown 会被转成纯文本（`toPlainText`），因为 Delta Chat 应用只显示纯文本。
- 纯文本 prompt 走 `sessionController.prompt`（Web 界面同一条路径，带 request-id 去重）；带附件的 prompt 走 `agent.followup`/`agent.steer` 并附 attachment-store 块，因为 controller 需要上传回执才能处理文件。
- 消息只有在交给 DSH 之后才标记为已读，启动时会处理“新鲜消息”，因此重启不会丢消息；request id（`deltachat:<chat>:<msg>`）保证同一条消息不会两次到达 agent。
- 只有当聊天自那条 prompt 之后又有新动向时，回答才会引用它。
- 工作状态用反应表示（Delta Chat 没有正在输入指示，而状态消息会变成一封多出来的邮件）：收下消息时 ⏳，并入运行中的轮次时 👀，轮次回答发出后移除。被反应的消息 id 存在 `state.json` 里，因此被重启打断的轮次留下的反应会在下次启动时清理，处理未读消息之前就清理。被 `/stop` 或 `/clear` 丢弃的消息也会清掉反应。
- 助手通过 Host 的 `subagent/start` 与 `subagent/end` 事件跟踪；一个助手属于其父会话（或经由 `parentSession` 的祖先）所在的聊天。它们的状态用 `sendEditRequest` 编辑同一条消息（每次变化一封小邮件，去抖 1.5 秒），而不是每条事件一封信；编辑失败时就把新状态作为新消息发出去。已结束的状态消息保持原样，下一个助手会开一条新的。`/agents` 读取父会话的持久目录（`subagents.listChildren`）和每个子会话最后的回答，因此重启后也能用。
- 会话不能在自己的回答投递到该聊天时，向该聊天发纯文本消息：否则回答会出现两次。这个拒绝写在 `sendToChat` 里，而不只是工具描述，因为模型确实会不听话地用它来“回答”。文件仍然可以发；随文件发送的文本如果与回答重复，就不再在回答里重复。
- 会话标题是 `DeltaChat-<person>-<task>`（与 Telegram 桥接的 `Telegram-<person>-<task>` 同形）。DSH 没有标题钩子，所以生成的标题会带着前缀和它自己的 source 再追加一次，让自动标题继续工作；在生成标题之前，标题是聊天名，作为用户标题设置，并在首个模型请求时调用 `sessionTitle.refresh`。DSH 内置的兜底标题会是那行发送者前缀，所以用第一条消息自己的文字替换它。person 和聊天名存在 `state.json`：会话 header 不接受额外键。
- Telegram 的按钮菜单变成编号列表，用“同一命令 + 编号”选择（`/model 2 5`），无状态，因此中途重启不会破坏这次选择。
- `/fork` 用聊天里被允许的成员新建一个群：这是 Telegram topic 在 Delta Chat 里的对应物。
- 只认已知的命令名，所以以路径开头的消息仍按普通消息处理。

## 运维

- 所有东西都在 `$DSH_HOME/deltachat`（能跨 Host 重启、跨保留 DSH home 的容器重部署存活）。
- 日志行除了写 Cordis logger，也写 stdout/stderr，因为 Host 不保留插件的 logger 输出。
- 命令行使用文件 spool（Telegram 机器人的 outbox 设计）：没有端口、没有 token，Host 停机时发送会等待。
- `allow` 通过 Host 的 `configEditor` 写 `allowedUsers`，绝不直接编辑 profile 文件。
- 默认中继：nine.testrun.org（chatmail 开发者维护的默认引导中继）与 chtml.ca（独立运营方，北美），这样一个运营方出故障也不会让机器人失联。

## 小程序（webxdc）

- 可靠通信仍只用 update 通道（`sendWebxdcStatusUpdate` / `WebxdcStatusUpdate` 事件）：它就是聊天里端到端加密的普通消息，离线可存、重开可回放。另加一条**默认关闭的可选实时思考流**：只在 1:1 聊天里，小程序调用 `joinRealtimeChannel()` 并完成应用层 `hello/ready` + `ping/pong` 握手后，bot 才把 DSH 的 `agent/assistant-stream` 里的 `reasoning-delta` 经 `sendWebxdcRealtimeData` 发过去；握手超时、心跳丢失或 API 不存在就回退到原来的 update 快照。realtime 是临时的、会丢的，不用于动作、快照或最终回答；webxdc 沙箱按规范**禁止**应用直接联网，HTTP 方案根本不存在。
- 实时思考内容**绝不进入 `state.json`、快照或聊天消息**：bot 只在当前 attempt 的内存缓冲里合并 120ms 的 reasoning 文本（带 `attemptId` 和 `seq`），`turn/end` 立即丢缓冲并发 `clear`；小程序也只放页面内存，断线、切会话、页面隐藏或本轮结束即清空。P2P 设置存在小程序所在设备的 `localStorage`，默认关闭，不随快照同步到其他设备。
- P2P 通道是“聊天内所有打开的小程序副本”共享的，不是 bot 与单个设备的私密单播；所以 bot 端用 `getBasicChatInfo().chatType === 'Single'` 强制只对 1:1 聊天建连。多设备同时打开同一 1:1 聊天的小程序时都能看到同一份实时思考；这符合“只给聊天参与者看”的边界，也意味着不能用它发送比普通聊天消息更敏感的内容。
- 实时思考不引入 Yjs / y-webxdc 等协作库：只有 bot 一个发送方、文本流按顺序追加，`attemptId` + 每 attempt 的 `seq` 就足够发现丢帧和重试重置，维护一份 CRDT 反而会把临时内容变成需要持久化的共享状态。DSH 的 `agent/assistant-stream` 与 webxdc 自带的 `joinRealtimeChannel()` 已经覆盖了所需的两个接口。
- 思考面板按「轮」累积，不按 DSH attempt 清空：每个工具步骤都会开始新的 assistant attempt，清空会让小窗反复变空/出现。新 attempt 用空行追加；`abandoned` 只回退该 attempt 的片段（记住 `attemptStartOffset`）；未看到 start 的后续步骤同样追加，旧步骤迟到的帧按 turn/step 忽略。只有读者原本就在底部时才自动跟随滚动，避免阅读时被反复拉到底。
- `notices` 与消息按时间合并：快照给消息带上 DSH `event.time`（`at`），给 notice 环带平行数组 `noticeTimes`；小程序把两者按机器人时钟稳定排序，旧的已停止/命令输出会随着新消息向上走。没有时间戳的旧快照/缓存仍回退到“消息后追加 notices”。这样不改变 `notices: string[]` 的现有字段形状，只是加了 `noticeTimes`。
- 机器人推全量状态快照而不是增量：应用按 `seq` 丢弃乱序包，丢一条 update 无害，机器人不必为每个客户端维护游标；快照自限 90 KB（core 单条 status update 软限 100 KB），超限先丢最旧消息。
- 动作带唯一 `id`，机器人按 id 去重（200 条环形）并在快照的 `acked` 里回执，应用据此安全重发（6 秒同 id 重发、再 6 秒标红换 id）——用幂等换送达，而不是给 update 加确认协议。
- 快照推送合并（静默 1 秒后推、最小间隔 4 秒）：每条 status update 是一封独立的加密邮件，逐事件直推会把聊天刷成邮件流。
- 命令输出双写：`appBridge.notice` 同时进聊天记录和快照的 `notices` 环（10 条），小程序因此可以复用全部文字命令而不丢输出。
- 机器人自己发出的 `.xdc` 不经 `IncomingMsg`（`fromId === SELF_CONTACT` 被忽略），所以实例注册有两条路：收到实例消息时（`onInstance`）和首条 update 反查 `getMessage`（`onStatusUpdate` 的发现分支）；实例 id 存 `state.json` 的 `webxdc` 映射，重启后恢复。
- `viewTypeOf` 增加 `.xdc → Webxdc`：否则小程序按普通 `File` 发出，客户端不会显示 Start 按钮。
- 打包用 `webxdc/build.ps1`（.NET `ZipArchive`，条目名显式平铺正斜杠）：Windows 没有内置 `zip` 可执行文件，而 `Compress-Archive` 的条目名在部分版本会带反斜杠，webxdc 容器要求平铺名。
- `index.html` 必须自己写 `<script src="webxdc.js"></script>`：这个 `webxdc.js` 不是包里的文件，而是宿主在 `webxdc://` 协议下提供的虚拟文件（Desktop 里它执行 `window.webxdc_internal.setup(...)`，Android 亦同），只有它被加载后 `window.webxdc` 才存在。漏掉这一行会让桌面端和手机端同时报“无 webxdc API、发0/收0”，页面却照常渲染——排查时应先看协议差异而非客户端版本。保留 `ensureApi()` 的轮询作注入时序的兜底。
- 小程序的用量尾行不单独算：`sessionMessages` 对每条 `assistant/message` 用 `usageLine(ctx, session, event.data?.turn)` 复用文字回答同一份 `tokenCost` 投影读数与格式化，所以两处永远一致；投影不存在或该轮没花费就不加。
- 「消息显示」是**按聊天保存的偏好**（`state.json` → `webxdcPrefs[chatId].delivery`，默认 `both`）。`app` 在 `turns.deliverTurn` 开头直接返回——回复只由快照递送、不再发聊天文本；`chat` 在生成快照时过滤 assistant 消息；`both` 是原有行为。偏好随快照的 `settings` 字段下发，小程序据此打勾，由 `{type:'setting',key:'delivery',value}` 动作修改。
- 快照带 `epoch`（机器人实例的创建时间戳）：插件重载后 `seq` 从 1 重新数，若只比 `seq`，小程序会把重载后的快照全部当成旧包丢掉，`acked` 永远到不了、已送达的消息显示“未送达”。小程序在新 epoch 到来时重置序号并忽略更旧 epoch 的迟到包；旧缓存（无 epoch）也重置一次序号。`seq` 仍用于同一实例内的乱序防护。
- 页面重开时 `setUpdateListener(cb, 0)` 会从 serial 1 重放全部历史 update：其中 epoch 之前（无 epoch 字段）的快照 `seq` 可是 50，比重启后的新序号大。所以“已知道 epoch（seenEpoch>0）后，没有 epoch 的快照一律忽略”——否则重放会把序号顶回 50，新一代的快照又被全部丢弃（实测截图复现过一次）。这是 epoch 方案必须配套的一步。
- 发送气泡的闪烁：acked 到得比“会话里出现这条 user 消息”早（acked 的快照是在动作刚派发时抓的），所以不能一 acked 就删本地气泡。现在 acked 只把气泡标成 ✓ 已送达；等快照的 `messages` 里出现带同一动作 id（`aid`，从 user/message 的 source.rpcId 的 `:xdc:<id>` 段提取）的用户消息，才用真实消息替换本地气泡。机器人侧重载前没有 `aid`，就用“同样文字的用户消息数量比发送时多”作回退。`aid` 也要等下次插件重载才进快照。
- 气泡按来源上色：快照给 user 消息加 `origin`——`source.rpcId` 是 `deltachat:<chat>:xdc:<id>` → `app`，`deltachat:<chat>:<msg id>` → `chat`，否则（Web UI 的纯 uuid）→ `web`。小程序里 Web 紫、Delta Chat 青、小程序蓝（默认色），About 里写图例。只改显示，不改消息本身。
- DSH 网页端也按来源上色：`conversation.chat.user.before` 是 chain slot（owner `{source, kind}`，返回非 null 即选中），注册一个 `select: owner => origin` 的组件给所在行加 `data-dsh-dc-origin`，再由插件 `ctx.effect` 注入的 `<style>` 给 `[data-message-bubble]` 改 `background-color`（`color-mix(…, var(--dsw-specific-bubble))` 自适应深浅主题）。Web 保持默认气泡；小程序蓝；Delta Chat 淡绿。只动显示，不动 session 数据。小程序端配色同步改为：Web 保持紫、小程序蓝、Delta Chat 淡绿（深字）。
- 快照里的“用户消息”只取 `source.kind === 'user'`：DSH 把时间提示、skill 目录、runtime 上下文、PTC 环境提醒、子 agent 通知、goal、模型切换等都记成 `user/message`（kind 各异），不过滤的话小程序会把几十条 `<system-reminder>…` 当蓝色用户气泡显示（实测截图复现）。`deltachat-post` 也一并排除。
- 多个 Delta Chat 聊天可以共用同一个 DSH 会话（多对一）：`state.chats` 本来就以 chatId 为键，删掉 `bind()` 里“别的聊天让位”的清理即可，新增 `chatsOfSession(sessionId)` 按 `boundAt` 最早绑定在前返回全部；`chatOfSession` 只当“主聊天”（标题的人名、助手状态卡）。session/event 的投递从单个 chat 改成逐个扇出：回答、文件、mirror 提示、goal 提示都发给每个绑定聊天（各自 `queueOut`、各自的 `webxdcPrefs.delivery`），reaction 收尾仍按 chat。提问与工具审批在所有绑定聊天里各发一份、共享同一份待答，谁先回复谁生效（`settle` 后从所有聊天移除）。一个会话仍然只有一个 DSH 标题，`person` 取最早绑定的聊天；`/sessions` 的 🔗 只表示“别的聊天也在用”，选中只是加入共享、不再抢占。
- 切换会话不再要求先 `/stop`（`/sessions` 选中、`/new`、`/workspace`）：用户只是想换个会话，不想终止已经跑了很久的轮次。切换时只把 chat 改绑（`reactions.releaseChat` 清掉该聊天旧消息上的 ⏳/👀），DSH 里那个会话继续运行，回答留在旧会话（不再发给已切走的聊天）；`/fork` 仍要求空闲。为了切走后不出错：提问/审批记录建立时的 `sessionId`，`consumeReply`/`settleApproval`/`pending`/`cancelChat` 都按当前绑定会话过滤（否则下一个消息会被旧问题吃掉）；`turns.onSessionEvent` 对“曾经绑定、现在无聊天”的会话仍跟到 `turn/end`（记住 `sessionTurns` 里有记录即可），切回来还能收到当轮回答、结束时清掉 ⏳；无人绑定时只收尾不投递。
- 小程序的 `notices`（命令输出，如切换成功后的“本聊天现在继续”）是每聊天一个 ring 并随每个快照重放，切换会话后旧的会一直留在消息列表里。`buildSnapshot` 记住该聊天上次快照看到的会话 id，变了就 `notices.delete(chatId)`（连同这次切换的确认通知一起消失，因为快照里的会话标题已经是新的）；同会话内 notices 照旧保留。
- 小程序 v2.0 的界面不“移植 DSH 前端”：DSH 客户端是大量 React 插件 + WebSocket RPC + session 投影的组合，webxdc 沙盒禁网、只能靠 status update，单文件也放不下；改为在同一个小程序里自绘移动端界面（顶部会话标题/连接点、输入框上方 chips、底部弹层选择器、状态页）。为此快照加 `controls`（当前模型/推理强度/访问模式/上下文 + provider→模型目录、effort/mode 选项），新增 webxdc action `control`，直接调 `controls.js` 的 `selectModel`/`setPermission`（与 `/model` `/effort` `/mode` 同规则，不解析命令文本输出）；`/model` 等命令仍保留给文字聊天。
- 小程序 v2.1 的按钮图标直接用 DSH 的 artwork：从安装的 `dsh-client-ui-primitives` 里取 `data-outline`/`think-outline`/`panel-left`/`flat-list`/… 的 SVG 内联进页面（权限用四个 `PermissionIcon*Artwork`，context 用 ContextMeter 的圆环），不引入图标库也不依赖外部资源；输入框上方四个控制 chip 只显示图标（省空间），当前值放进 title/aria-label，弹层里仍以 ✓ 标当前项，圆环显示用量占比。
- 小程序发图片/语音不用 Delta Chat 的 `sendToChat`（它会弹“选聊天→生成草稿→再点发送”的对话框，打断小程序流程），而是把文件以 base64 放进 webxdc `upload` action，随 status update 到机器人，由 `dispatchAppUpload`/`composeUpload` 按聊天消息同样的规则入会话（图片→ image/file 附件，语音→转写 + 文件附件）。代价是单条 update 有 `sendUpdateMaxSize`（约 128KB）限制：图片在 canvas 上先缩尺寸转 JPEG 直到放得下，语音用 MediaRecorder 24kbps 并在累积到上限约 62% 时自动停。录音依赖 webxdc 环境的 `MediaRecorder`/麦克风权限（Delta Chat desktop 的权限白名单含 media），不支持时给 toast 提示。
- 顶栏精简：标题只显示会话名（去掉 `DSH · `），`DeltaChat-<人>-<任务>` 这种自动标题显示时去掉前缀只留任务（完整标题放 title/tooltip）；副标题加 Agent 预设（模式）的图标+名字：快照 `session.preset` 取 `agent.session.header.agentPreset`，内置 id 映射到 DSH 客户端的中文名（standard 标准模式、chat 聊天模式、ptc PTC 模式、minimal 极简模式、cordis 创造模式），自定义预设用 name/id；图标是 DSH 的 `IconAgentPresetOutlineRegular`（DSH 的 AgentPresetLabel 也用它）。
- 小程序新建会话向导（v2.5）：菜单「新会话」/ 会话列表的「新会话」行不再直接发送 `/new` / `sessions wi 0`，而是打开向导弹层选 **工作区** 和 **模式**（Agent 预设），再发 `{type:'new-session', workspace, preset}`。机器人端 `startAppSession` 校验 workspace 在 `listWorkspaces(ctx)` 里、preset 在 `agentPresets.list()` 里，然后 `reactions.releaseChat` + `store.release` 并把这个 chat 的 cwd 与 `preset` 写进记录；`ensureAgent` 创建下一个会话时优先用 `record.preset`（否则仍用配置的 `agentPreset`）。快照加 `presets`（来自 `agentPresets.remoteExportList()`，没有则 `list()`；内置预设用中文名）与 `pendingPreset`（会话被释放后标题旁仍显示将要使用的模式）。
- 小程序图标（v2.6）：用 DSH 自己的鲸鱼 `FishLogo`（path 取自 `dsh-client-ui-primitives`），颜色从黑改成紫 `#7c3aed`，透明 256×256。`webxdc/icon.svg` 是源文件，用 headless Edge 渲染成 `webxdc/icon.png`；webxdc 规范约定包根 `icon.png` 即应用图标（不要自己加边框/底色，Delta Chat 会切圆角）。`build.ps1` 现在打四个条目：index.html、markdown.js、manifest.toml、icon.png。
- 会话管理（v2.7）：置顶/归档/重命名直接调用 DSH：`workspaceRegistry.pinSession/unpinSession/archiveSession/unarchiveSession`、`sessionController.rename({sessionId,title})`；`sessionPicker` 从 `pinnedSessionIds` 给行加 `pinned`，并用新的 `archivedSessionsInWorkspace()` 生成每个工作区的 `archived` 列表（已归档默认隐藏，折叠区可展开）。DSH 没有删除会话的 API，所以「删除」由插件做：只允许非运行中的会话；释放绑定的 Delta Chat 聊天、从归档/置顶集合移除、对每个包含它的 workspace 调 `detachSession`、删 `~/.dsh/sessions/<project>/<sessionId>/` 目录与 `~/.dsh/storages/session_projcache/sessions/<id>.json`，并清 `contexts` 状态。提示：DSH 内存里已加载的 session 对象不会被回收，重启 DSH 后彻底干净；已归档的会话要先取消归档才能打开。
- 上下文开关（v2.7，只对 agent preset `chat` 显示）：DSH 的模型可见历史只由 session surface 决定，且 loop-built request 是 frozen 的、不能改，所以「关闭上下文」要在 `agent/pre-step` 钩子里改 surface：关闭时把非 system 的 surface 节点用一个 `user/message`（source kind `dsh-context-control`, form `placeholder`）replace 掉（`surfaceOp:{op:'replace',startSeq,endSeq}` + `sourceEventSeqs` 列出所有被覆盖节点）；模型这一步只看到 placeholder + 新消息。首次关闭时把 `deriveMessages()` 里的 user（source kind user）/assistant（source kind model）文本存到 `contexts[sessionId].saved` 当「关闭前上下文」。恢复时选：none = 只放回 saved；all = saved + 关闭期间全部对话；last = saved + 关闭期间最后一轮（最后一个用户消息起）。恢复通过再把整段非 system surface replace 成一条 context-control 的 transcript 文本消息实现（不是恢复原始事件），之后继续正常对话。这个机制不改 DSH 日志语义（模型可见 ⟺ 日志可重建）。placeholder/transcript 的 source.kind 不是 `user`，所以小程序的消息气泡不会显示它们。
- 删除会话的竞态（v2.7 修）：DSH 没有把 live session 从内存里移除的公开 API。删除文件后该 session 仍在 `ctx.sessions`/`agents` 里，`sessionQuery.listSessions` 仍会返回它（cwd 匹配 workspace），于是还能被选回 → 绑回 → 写文件 ENOENT → 聊天变僵尸。修复：删除时在插件 state 里写 `deletedSessions[sessionId]=Date.now()`；`sessionPicker` 的 active/archived 列表与 `/sessions` 命令都按 tombstone 过滤，`adminSession` 对已 tombstone 的 id 直接拒绝。彻底清理内存里的 live 对象只能重启 DSH（重启后 persistence 里已无此 session，tombstone 也就没用了）。症状排查方式：`msgs` 里看 `❌ ENOENT ... sessions/<proj>/<id>/session.v4.jsonl.zstd`，`state.json` 里看 chats 是否仍绑定该 id。
- 语音气泡（v2.8）：发给模型的 prompt 文本不动（转写说明对模型有用），但快照里不再原样展示：`voicePromptInfo(shown)` 识别 `[Delta Chat voice message "name", 0:08, transcribed by ...]` / `[Voice message "…" from the DSH mini-app, 0:08; the file is attached]` 几种头，把转写正文放进 `text`，事实放 `voice:{name,duration,by,problem,detail}`；原头文本丢掉，快照大小不增加。前端 `voiceBubbleHtml()` 渲染 mic 徽章 + 「语音消息」+ 时长 + 转写/未转写 chip + 正文 + 小注（by · 可能有误 / 没有识别到语音 / 未转写：原因）。`src-chat` 的浅色气泡里徽章背景改用深色半透明。
- 桌面端录音权限（v2.9）：不是我们代码能弹授权。查 Delta Chat desktop 2.69.1 的 `webxdc.ts`：webxdc 窗口用独立 partition，`createSession` 里 `ALLOWED_PERMISSIONS = ['pointerLock','fullscreen']`，`media` 直接 DENIED（日志 "DENIED permission 'media' to webxdc"），system prompt 都没机会出现；手机端由 OS 原生弹权限请求（所以手机能录）。缓解：`getUserMedia` 失败时按 `error.name` 分类；NotAllowedError/SecurityError 打开「无法录音」弹层说明 PC 限制，并提供「选择音频文件…」后备（`<input type=file accept=audio/*>` → base64 → 同 `kind:'voice'` upload；限制 ~128KB，能读到 metadata 时带 seconds）。不支持和权限被拒的其它情况给具体 toast。将来 Delta Chat desktop 放开 media 权限后无需改动即可恢复录音。
- 小程序头像（v2.11）：按确认的 A3 稿实现——36px 圆形头像只在每组连续消息的第一条出现。机器人用包内的 `icon.png`；1:1 聊天的用户头像取 `getBasicChatInfo().profileImage` 指向的 Delta Chat 资料图（≤30 KB，按文件 magic 识别 jpg/png/gif/webp），转 data URL 放快照的 `user.avatar`，快照因此多几 KB 到约 40 KB，仍受 90 KB 上限约束；没设头像用名字首字圆标。头像圆心落在气泡顶边上：上半在外、下半嵌进半径 22 的缺口，头像与缺口留 4px，缺口与顶/左接合处各用 R6 圆角，头像中心线离屏幕边 4px，用户侧镜像。气泡轮廓用 canvas 画（取原 computed fill/border 颜色后设成 background-image），因为纯 CSS 做不出带 R6 过渡的凹半圆；只在 group start 插入 23×13 的 float 占位，连续消息和语音气泡维持普通气泡。群聊没有逐发送者头像：快照的消息还没有 sender 字段，先用名字首字；这一点未假装成“群成员头像”。
- 小程序 Markdown（v2.11）：自写 `webxdc/markdown.js`，不引入外部库——DSH 自己的 markdown 栈是 micromark/mdast + React + shiki，不能直接放进无构建、离线、受沙盒限制的 webxdc 单页；marked 类库还要额外的 sanitizer 与许可/体积。小解析器先 escape 全部 HTML，再支持段落/换行、标题、粗斜体/删除线、行内与围栏代码、链接与裸 URL、引用、有序/无序/嵌套列表、任务项、分隔线、表格；链接只允许 http(s)、mailto 和相对地址。`webxdc.js` 是宿主虚拟文件，不能打进包；`markdown.js` 是真实文件，两个打包器（`build.ps1`、`build-xdc.mjs`）与自检清单都要同步加这个第四条目。

## Fork 差异

- 包名从 `@soffits/dsh-deltachat-bot` 改为 `dsh-deltachat`，`cordis.patch.yml` 的两个行引用同步更新；`bin` 仍是 `dsh-deltachat`。
- 保留功能标识以维持兼容：Loader 行 id 与设置命名空间仍是 `deltachat-bot`，Host 服务名仍是 `deltachatChats`，因此其他插件的发送代码与 `deltachat_send` 工具无需改动。
- 文档改为中文优先（`README.md`），英文原文保留在 `README.en.md`。代码、注释与 commit 仍用英文。
- 新增 `locale/zh.json`，让插件在 DSH 界面里显示中文标题与描述。
- 不改变运行时行为：所有功能（会话/群、命令、镜像轮次、语音转写、附件、目标控制、`deltachat_send` 工具、命令行 spool）全量保留。
- 移除了上游的 GitHub CI 配置与发布相关字段（私有分支不再发布到 npm）。依赖版本仍锁定在上游测试过的组合（`@deltachat/*` 2.69.0）。
- 修好一个在 Windows 上必挂的单测：语音转写那条用 POSIX `echo` 作为 `transcriber: command`，而 Windows 没有 `echo` 可执行文件。Fork 改为指向当前 Node 可执行文件（`process.execPath -e`）打印预期文本，它在跨平台下都可用，并顺带去掉了正则里为该过程拼接文件路径而遗留的尾部空格。
- 修好 `dsh-deltachat allow`：在装有 HMR 的 Desktop profile 里，`configEditor.edit` 会因为在已打开的 HMR 事务内被调用而报 “HMR transactions cannot be nested”。`allowUser` 现在先试配置编辑器，失败时把该指纹写进插件自有的 `state.json`（`state.allowed`），而允许列表始终读取“配置 `allowedUsers` ∪ state 里额外加的键”。这样 `allow` 在这些 profile 里也能可靠地把人加进白名单，同时不破坏正常 profile 里的配置编辑器路径。
- 图形化设置：新增 `client.js`（Client 半侧），在 `settings.section` 注册「Delta Chat」分区（`settings.section.icon` 提供图标），在 `settings.onboarding` 注册首步引导（中继创建 vs 手动配置，选完写 `accountMode` + `setupDone` 才开始建号）。页面读写配置走 `ctx.remote.settings`（DSH 标准设置通道），手动账号的地址/密码走 `ctx.remote.credentials`（`DELTACHAT_ACCOUNT_ADDRESS` / `DELTACHAT_ACCOUNT_PASSWORD`，凭据不进配置文件），状态与邀请链接走插件自注册的 `/dsh-deltachat/status` 路由，删除重建走 `/dsh-deltachat/account/reset`。路由策略由插件自己实施：仅回环 Host 头可读，写操作还要求 `Origin` 与 webserver 同源同端口。
- 默认中继改为 `cm.project26.cc`（原 `[nine.testrun.org, chtml.ca]`），跟随本部署的网络可达性；`nine.testrun.org` 仍可通过 `relays` 配置加回。
- 新增 `accountMode`（`relay`/`manual`）与 `setupDone` 两个 volatile 配置：`setupDone: false` 时 `startRuntime` 进入 `needs-setup` 等待引导（不建号、不重试），由 `settings/document-updated` 与 `credentials/reference-updated` 事件唤醒；手动模式启动时从凭据读地址密码，缺失同样停在 `needs-setup`。但“第一次读到空”不算缺失：这一行可以在凭据存储（`credentials-local`）还没加载完 `.credentials.yaml` 时就 apply，冷启动实测会因此把机器人永久停在未配置状态，所以手动模式改为按 200ms/500ms/1.2s/3s 再读三次，仍空才判定缺失。
- 「删除账号并重建」是一个操作两个调用方（`user-actions` 模式）：Host 内的 `resetAccount()` 停核心、等待子进程退出（`startServer` 新增 `closed` 承诺）、重试删除 `accounts/`、清 `state.json` 的聊天绑定/待授权/发送记录/反应（保留白名单）、重启建新号；HTTP POST 路由与 spool 的 `reset-account`（CLI `dsh-deltachat reset`）都调它。
- 修了一个 spool 隐患：`stopRuntime` 期间 `spool.start()` 的 `recover()` 会把**正在处理**的 `.processing` 请求改回 `.json` 造成重复执行（删除重建时表现为 startServer 被调用三次）。现在 `createSpool` 用 `inFlight` 集合跳过本实例正在处理的请求。
- 手动账号支持自定义 IMAP/SMTP：新增 6 个 volatile 配置（`imapServer`/`imapPort`/`imapSecurity`、`smtpServer`/`smtpPort`/`smtpSecurity`，加密取 core 的 `Socket` 值 `automatic|ssl|starttls|plain`），设置页在手动凭据卡下新增「服务器（可选）」卡片。实现改用 core 的现代接口 `addOrUpdateTransport(accountId, EnteredLoginParam)`（`configure()` 自 2025-02 起已弃用），空字段传 `null` 交给核心按域名自动配置；`sameLogin()` 对比现有 transport，参数没变就不重写，避免每次设置变更都触发重连，密码仅在 core 返回了明文时参与对比。
- 语音消息在本 DSH 版本跑通的三处适配：① 上游代码取 `ctx.get('speech')`，而本版本服务名是 `speechToText`（全盘确认没有名为 `speech` 的服务），改为 `speechToText ?? speech` 兼容两个名字；② SenseVoice 提供方在模型未准备时**拒绝转写**（只有浏览器 UI 有准备按钮），`voice.js` 新增 `ensureSpeechReady()`——转写前若 `snapshot()` 显示 `unprepared/cancelled` 就调 `prepare()` 并轮询就绪（上限 10 分钟，支持 signal 取消），`ready/standby` 或无目录信息则直接放行；③ 本机原无 ffmpeg，用 winget 装 Gyan.FFmpeg 9.1，并把绝对路径写进 `ffmpegPath` 配置（运行中的 Host 看不到新 PATH，volatile 配置即时生效）。真实链路已验证：手机 .m4a → ffmpeg 解码 → SenseVoiceSmall (INT8) 转写 → 文字进会话 + 原音频附上。
- 轮次的用量/费用不自己算：装了 `@local/dsh-token-cost` 时，从它注册的 `tokenCost` 会话投影里取该轮的 `{ tokens, amount, currency }`，再按它 Client 半侧同样的规则格式化（`999`/`12.3k`/`1.9M`、`≈ ¥0.1494`），追加成回答末尾一行；投影不存在、读失败或 `showCost: false` 就不加。这样价格表、峰谷时段与币种只有一处真相，本插件不复制定价逻辑。
- 本地消息保留：新增 `deleteDeviceAfterDays`（默认 14 天，0 = 永久），映射到 core 的 `delete_device_after`（秒），由 `ensureAccount → applyLooks` 在启动和每次设置变更时写入——所以改天数即时生效，且按 core 文档对**已存消息回溯生效**。设置页新增「本地消息保留」卡片，状态负载带 `deleteDeviceAfterDays` 便于核对。
- 分享包用“整个目录打 zip”的方式（顶层 `dsh-deltachat/`，含 `node_modules/`、源码与文档），文件名带版本与平台：`dsh-deltachat-1.1.0-offline-win-x64.zip`。不用 `npm pack`：它会排除 `node_modules/`，而离线安装正是靠随包的 `@deltachat/stdio-rpc-server-win32-x64` 原生核心和其余依赖；`package.json` 不声明 `dependencies`，DSH 安装时便不会去联网下载。其他平台要另出带对应 `@deltachat/stdio-rpc-server-<os>-<arch>` 核心的包，当前只有 Windows x64 这一种。
- 小程序输入框（v2.12）：参考 DSH 手机版 composer 的 `＋` 按钮，输入行最左加「添加与指令」入口，打开底部弹层：发送图片、录音；会话列表、新会话、模型/推理强度/访问模式、上下文开关、停止当前轮次、状态、消息显示、`/help`、关于。复用现有菜单、底部弹层与图标，顶栏菜单也显示同样的分组；纸夹和麦克风保留为直达按钮。DSH 的 `/` 触发菜单与 `@` 文件引用暂不借：前者需要给小程序文本输入补斜杠命令派发，后者需要文件引用协议，留作后续。
- 小程序输入区（v2.13）：输入框改为单张圆角卡片（B–G）：发送键在「运行中且无字」时为停止，有字回发送；占位随 busyMessages 在插入/排队之间切换；上下文占用条用 controls.context；图片/语音先 staging 预览再发送；最后一条回答下复制 Markdown / 重试上一问。
- 小程序待办/时间线（v2.13）：待办读 sessionProjections 的 `todos`，显示在输入卡片上方（折叠条、首次自动展开）；时间线第一期直接用有界 `turnOutline` 摘要，不重建 DSH 的完整 Trajectory。
- 小程序导航与设置（v2.13）：左上改为左栏抽屉（会话列表 + 底部插件/设置），右上是菜单（对话/时间线/状态/消息显示/关于）；主题三选一为浅色/护眼米色/深色，选择存 webxdcPrefs.theme（未选时沿用系统媒体查询）。
- 小程序图片与插件（v2.13）：图片缩略图用 attachments.readImageRequest 生成（最多 4 张、总字符预算 30k），全量快照仍受 90KB 限制；插件页通过宿主 pluginManager 的 listBundles/setBundleEnabled/installBundle，只接受目录中提供的 spec，并保护 dsh-deltachat 自身与 build-script 审批。
- 插件确认（v1.3.1）：插件页的启用/停用、安装均为两步操作——第一下打开确认弹层（说明插件与热重载影响），第二下确认才发送 action；不会自动同意构建脚本或绕过 DSH 的版本约束。
- 权限选项文案（v1.3.2）：小程序不再显示 permission preset 的原始 id，按 DSH 的四个标准值映射中文（仅可查看 / 工作区内修改 / 完全权限 / 自动审查，自动审查带 EXP 徽标），并使用 DSH permission-presets UI 的四个 PermissionIcon 路径（菜单 regular 1px，触发 chip medium 1.3px）。未知自定义 preset 仍回退到宿主提供的 name。
- 上下文/Token 用量（v1.4.0）：去掉输入卡片底行的第二个上下文圈；底部 dock 唯一保留的是「圆环 + 百分比」按钮，不显示「上下文」。占用率按 DSH ContextMeter：取 contextPressure 的 projectedTokens ?? pressureTokens / contextWindow 后四舍五入；详情读取 contextBreakdown（系统提示词 / 工具定义 / 对话消息）。
- Token 用量（v1.4.0）：snapshot 新增 DSH 的 tokenUsage 与 contextPressure/contextBreakdown；底部另显示 tokenUsage 汇总（缓存命中百分比）与 tokenCost 的会话累计消费，点击 Token 用量打开精确总量/未缓存输入/缓存读取/缓存写入(非0才显示)/输出。只传 tokenCost 的摘要 {amount,currency,text}，不把其 days/hours 账本塞进 90KB 快照。
- Manifest 名称（v1.4.0）：webxdc `name` 改为中文「紫鲸」；Delta Chat 的窗口标题由 manifest.name + 聊天名拼成，不再有「Purple Whale」。英文文档与 npm 描述继续使用 Purple Whale。
- 底部 dock 紧凑文案（v1.4.1）：手机上窄——累计消费只显示金额（去掉「累计消费」与「≈」），Token 用量按钮只显示 token 数与命中率（去掉「缓存命中」字样）。点开的详情卡保留完整标签与精确数字。
- 设置页中继编辑（v1.5.0）：状态卡中继行右侧「修改」打开弹窗，直接管理当前账号的 Delta Chat transports：addTransportFromQr(dcaccount:<domain>) / deleteTransport(addr)，并把增删同步回 relays 配置；旧的中继文本框仍保留给配置层。最后一个中继在 UI、客户端 handler 与服务端 /dsh-deltachat/relays 三处都拒绝删除（按钮禁用、RPC 前 count check）。新路由只允许 loopback + 同源 Origin。
- 双语 UI（v1.6.0）：插件设置页新增 `language: auto|zh|en`（默认 auto）；auto 读 `ctx.locale.getSnapshot().active`，只支持 zh/en，其余或读不到时回退中文；页面用自带的字典翻译（`state.*` 嵌套键按点路径查找）并用 `useSyncExternalStore` 跟随 DSH 语言变化。小程序全部中文 UI 字面量改为经 `T()` 查英文表；语言优先级为 `settings.language` 的显式 zh/en，否则 `navigator.language`（Delta Chat webview 的语言）的 en/zh 前缀，其余回退中文。小程序「设置」新增「跟随 Delta Chat 的语言 / 简体中文 / English」，与主题一样通过 `{type:'setting', key:'language'}` 存 `state.webxdcPrefs[chatId].language`，快照 `settings.language` 回传。英文权限名与 DSH 的 Read Only / Workspace Write / Full access / Auto review 对齐。
- 小程序会话统计（v1.7.0）：快照只透传数值字段 `sessionStats`（turns/steps/llmMs/toolMs/ttftMs/ttftSteps/decodeMs/decodeTokens）；底部 dock 的紧凑按钮只显示 `{tps} tok/s`，点击打开「会话统计」显示轮次/步数、模型用时、工具调用用时、TTFT 平均与 TPS。格式化复刻 DSH：<60s 保留一位秒、否则 `{m}分{s}秒`（英文 `{m}m{s}s`），TPS <10 保留一位小数否则取整；轮次/步数与对话框标签也走中英字典。
- 会话统计图标（v1.7.1）：紧凑按钮加入 DSH 的 `gauge-outline` 图标（同源 SVG path，嵌进小程序 ICONS）；收起文案仍是图标 + 速度（如 `88 tok/s`），不加标签/轮次。
- 小程序自适应时间线（v2.24）：快照多带一份紧凑的 `taskTimeline`（由 DSH 的 `timeline` 会话投影读取），按 DSH 的 `timeShare`/`done` 规则算进度，按 32KB 字节预算裁剪 details、讨论、报告与多余任务；不会挤掉聊天消息。任务树存在时输入框上方和「时间线」弹层自动切到任务树，否则仍用 `todos` 和 `turnOutline`。读操作覆盖树、任务、报告、讨论与回复；写操作**直接调用 DSH 的 Timeline 服务 `ctx.get('timeline').edit`**——暂停/继续、优先级 `P0–P3`、树/任务/报告讨论，以及确认后的任务树移除。控制与讨论保存后复用 `dispatchText` 把与 DSH 官方时间线客户端相同结构的提示发进会话（含 `回复引用: <annotation id>`，让智能体用 `timeline_reply` 回复），再像官方客户端一样记录 control 的 delivery；不另造任务或讨论数据，也不把时间线内容写进 `state.json`。`import`/`export` 需要文件选择和较大的 checkpoint，仍留在 DSH Web。
- 多附件顺序批次（v2.25）：一次发送多个小程序附件时，发送端给每片 `upload` 加 `{batchId,index,total}`（文案随 index 0），机器人侧 `upload-batch` 按批次和序号暂存，集齐后才调用 `composeUploadBatch` 一次提交；图片文本按 `Picture i/N` 标注，附件块按原顺序排，说明只追加一次。单附件保留原路径。每个分片在整批提交前不 ack（避免小程序过早移除“发送中”），两分钟未集齐则超时、发一条提示并丢弃半批；一批最多 30 个附件，避免超过快照的 30 项 ack ring；插件卸载后 abort 的批次不会再提交（即使 compose 已在进行）。批次只存在内存中，Host 重启会失去未完成批次。
- 小程序多选图片（v2.26）：`file-image` 输入开启 `multiple`；`onImagePicked` 先把 `FileList` 复制成数组，再重置 input，逐张异步压缩并追加到 staged，保持选择顺序。单张失败只弹出该张的错误，不影响其余图片；全部处理完再按成功/部分成功显示一次提示。多选仍走 v2.25 的整批顺序提交。
- 手动模式 setupDone（v1.11.1）：设置页保存模式时与 onboarding 一样写 `setupDone: true`；成功保存手动凭据后也补写该标记。旧配置如果已经有 `accountMode: manual` 和两项凭据，客户端会自动补标记，后端启动也把「手动模式 + 凭据齐全」视为已完成选择，避免停在 `needs-setup`。
- 离线包瘦身（v1.11.1）：`typescript` 是 `yerpc` 声明的间接依赖，只服务类型生成，运行时 bundle 不 import 它；`@types`、`undici-types` 也是同一来源的类型包。打包脚本在 `npm install` 后删除 `typescript`、`@types`、`undici-types` 以及 `tsc`/`tsserver` bin shim，并用断言防止残留。Windows 离线 zip 从约 24.4 MB 降到 12.0 MB。
- 快照严格 JSON 与 emoji 截断（v1.11.2）：`clip()` 的 UTF-16 `slice` 恰好切到 emoji 代理对中间时会留下孤立高代理；`JSON.stringify` 写出 `\ud83d`，JS 能 parse，但 Delta Chat 核心的严格 JSON 会拒收整条 state update，表现为普通聊天正常而小程序空白/不更新。现在 `clip()` 在省略号前丢掉悬空高代理；`src/webxdc.js` 导出 `snapshotJson()`，对每个 string 做 `toWellFormed()` 再 stringify，`buildSnapshot` 的 5 处序列化（初始 + 4 个收缩循环）全部改用它；回归测试覆盖 clip 边界、toWellFormed 以及是否还残留裸 `JSON.stringify({ payload: snapshot })`。
- 手动凭据直达 setup（v1.11.2）：只把单选框切到 manual 后直接点「保存凭据」时，配置仍是 relay，之前的 `saveCredentials` 补写条件和自动修复 effect 都不会触发。设置页新增 `saveManualCredentials` 包装：凭据保存成功后若配置还不是 manual 或 setupDone 非 true，就补写 `{ accountMode:'manual', setupDone:true }`；按钮改走包装。现有启动兜底与 effect 保留。
- 小程序发送文件（v2.27）：`+` 菜单新增「发送文件」，`<input id="file-any" type="file" multiple hidden>` 任意文件多选；`addGenericFile` 检查大小、读 base64、按 `file` 加入 staged，卡片显示文件图标、名称、大小和状态。服务端 `composeUpload` 接受 `kind:'file'` 并保存为 file attachment；`composeUploadBatch` 会和图片一起保持顺序，图片与文件分别标 `Picture i/N` / `File i/N`。小文件单条 `upload`；超过 update 上限时 `sendUpload` 按 base64 4 字符对齐切片，至多 64 片，所有片共享 action id（`src/upload-chunks.js`），以便按整个文件确认。`onStatusUpdate` 用 `(id, chunkIndex)` 去重，`acknowledge` 对已在 ring 内的 id 去重；`uploadChunks` 全部收齐才还原并进入 `upload-batch`/提交，超时只提示不交半份文件。单片仍受 `sendUpdateMaxSize`，单文件上限约 limit × 64 × 3/4。
- 离线包锁文件元数据（v1.11.3）：裁剪 `typescript` / `@types` / `undici-types` 后，`node_modules/.package-lock.json` 仍把这些已删包列为已安装。它在运行时不参与解析，但会误导检查；打包脚本现在在裁剪后删除该隐藏锁文件，并加回归测试。
- 小程序切换会话加载条与稳定 id（v2.28）：点会话行后立即收起抽屉，在聊天区顶部显示「正在加载会话… · 目标标题」的细进度条（`#session-loading`，34% 宽的色彩条循环滑动），直到收到 `session.id === target` 的快照，或该动作的 ack（拒绝时）、或 30 秒超时；加载期间再点其他会话会被忽略，防止两个切换请求乱序。点击不再发 `/sessions <工作区> <序号>`，而是发新的 `switch-session` action（只带稳定 `sessionId`）；机器人按 `workspaceRegistry.archivedSessionIds` 与 `sessionQuery.listSessions` 实时校验：已归档→提示先在电脑端取消归档；已删/找不到→提示不存在；两者都只刷新快照、不切换，避免旧列表序号在新列表里指到另一个会话。正常目标走 `releaseChat → bind → ensureAgent`，与 `/sessions` 路径一致。
- 会话列表刷新（v1.11.4）：列表仍是快照的 `workspaces`（每次 `buildSnapshot` 从 registry/sessionQuery 重新生成），不是独立推送。现在打开会话抽屉会发一次 `hello` 强制拿新快照；插件旁听 DSH 的 `workspace/session-archived`、`workspace/session-unarchiving`、`api-session/added`、`api-session/removed` 以及 `session/title`，给所有绑定聊天的 webxdc 调度新快照（coalesce）。即使仍有并发/未知的列表变化，稳定 id + 服务端实时校验保证不会误切，ack 会让加载条结束并显示新列表。
- 会话加载期间锁输入（v2.29）：`renderSessionLoading()` 在 `sessionSwitch` 非空时把 `#input` 设为 `disabled` 并 `blur()`（收起手机键盘），同时禁用加号、图片附件、麦克风、模型/强度/访问模式/上下文按钮；`updateSendState()` 在锁定时禁用发送键并切换为「正在加载会话…」标题；`doSend()` 和 `sendMessage()` 也有防御性拦截。目标快照到达、失败 ack 或 30 秒超时都会走 `clearSessionSwitch()` 解锁；输入框原有草稿保留。
