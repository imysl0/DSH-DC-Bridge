# 紫鲸 · Purple Whale

中文 · [English](README.en.md)

> **紫鲸**（English: **Purple Whale**）——把 DeepSeek Harness 接入 Delta Chat 的桥接插件，包名 `dsh-deltachat`。仓库：<https://cnb.cool/linshi-2026/DSH-DC-Bridge>

用 [Delta Chat](https://delta.chat) 从手机访问 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里的会话。插件在 DSH 内运行一个 Delta Chat 机器人：它会自己创建一个 chatmail 地址（端到端加密，不需要手机号、不需要注册），并让这个地址同时挂在多个中继（relay）上，某个中继宕机时仍然可达；每个 Delta Chat 聊天对应一个 DSH 会话。你像在 Web 界面里一样给它发消息，回答、文件和图片会以消息的形式回到手机上。

> 本仓库基于 [`@soffits/dsh-deltachat-bot`](https://github.com/soffits/dsh-deltachat-bot) `v0.2.0`（MIT）fork，名字叫**紫鲸**（英文 **Purple Whale**）。上游运行时与全部功能保持不动，并在其上做了大量扩展：**多聊天共享同一会话**（运行中也能切换）；**webxdc 小程序 v2.x**——模型 / 推理强度 / 权限 / 上下文用量图标 chip、会话与工作区选择器、新建会话向导（选工作区 + 选 Agent 模式）、**会话置顶 / 重命名 / 归档 / 删除**、**图片、语音与文件发送**（base64 upload action；普通文件可分片）、语音气泡、**上下文开关**（全不加入 / 全加入 / 仅最新 1 轮）、顶栏精简与模式徽章、DSH 同款图标、紫鲸图标；以及配合这些功能的命令、状态结构与测试。各版本的完整改动见 [CHANGELOG.md](CHANGELOG.md)。

## 安装

需要 DeepSeek Harness `0.4.0-0` 到 `0.4.x`（整个 0.4 系列，含 alpha/beta/rc 与后续小版本；本版本实测 `0.4.0-rc.1`；`0.3.0-rc.1` 起的 `0.3.x` 也兼容）与 Node.js 22 或更高版本。Delta Chat 核心是**自建预编译版本** `2.74.0-unencrypted.1`（[`linshi-2026/deltachat-core-rust`](https://cnb.cool/linshi-2026/deltachat-core-rust) 的 `restore-unencrypted` 分支，恢复未加密聊天），随仓库放在 `vendor/deltachat-core/`，无需编译；`-offline-*.zip` 离线包已内置对应平台核心。JSON-RPC 客户端用 npm 的 `@deltachat/jsonrpc-client@2.73.0`。

**方式一：从目录安装（分享包解压后）**

1. 把 `dsh-deltachat/` 文件夹放到任意位置（例如 `~/plugins/dsh-deltachat`）；
2. 在 DSH Web 界面打开 **Plugins**，点 **Add plugin**，选择该文件夹；
3. 等安装完成，插件页出现 `dsh-deltachat`，并在 **设置** 里出现 **Delta Chat** 分区。

命令行等价写法：

```sh
dsh plugin --profile "$DSH_PROFILE" add /absolute/path/to/dsh-deltachat
```

**方式二：从 tarball 安装**

```sh
dsh plugin --profile "$DSH_PROFILE" add ./dsh-deltachat-1.11.23.tgz
```

安装过程中的依赖（`@deltachat/*`、`@deepseek-ai/schemastery`）由 DSH 的插件管理器自动安装，无需手工 `npm install`。

> Linux 提示：若使用本地 SenseVoice 语音转写，需要系统里有 `ffmpeg`（`apt install ffmpeg`），并在插件配置里确认 `ffmpegPath` 指向它。

这个 bundle 会插入两个插件行：`deltachat-bot`（机器人本体）和 `deltachat-bot-tools`（为 agent 注册 `deltachat_send` 工具）。

## 首次启动

首次运行时，空白主页会弹出**启动引导**，让你选择账号方式：**中继创建**（默认 `cm.project26.cc`，自动创建新 chatmail 地址）或**手动配置已有账号**（填写邮箱地址与密码，保存在 DSH 凭据里）。完成选择前机器人保持 `needs-setup` 状态，不会创建账号；也可以点「稍后再说」，之后在 设置 → Delta Chat 里再选。

选好后，机器人在 `relays` 里列出的中继上创建 Delta Chat profile（默认是 [cm.project26.cc](https://chatmail.at/relays)），这一步需要几秒钟。随后它会生成二维码和邀请链接：

```sh
dsh-deltachat invite          # 打印邀请链接；二维码在 $DSH_HOME/deltachat/invite.svg
```

在装了 Delta Chat 的手机上打开这个链接，或在应用的“新建聊天”界面扫描二维码。手机和机器人交换密钥，聊天随即出现。

## 图形化设置

**设置 → Delta Chat** 分区（含启动引导）提供：

- **界面语言**：可选「跟随 DeepSeek Harness」（默认）、简体中文或 English。DeepSeek Harness 是中文或英文时直接跟随；其他语言或无法识别时回退中文；
- **状态卡**：运行状态、地址、中继、连接、已授权/待授权/聊天数量、邀请链接（一键复制）与**邀请二维码**（手机可直接扫），带**启动 / 停止**按钮（对应 `enabled`，即时启停机器人）与刷新；中继行右侧的**修改**按钮会打开弹窗，直接添加或删除当前账号实际使用的 Delta Chat 中继（transport），最后一个中继不能删除（按钮禁用，服务端也会拒绝），避免机器人失联；
- **账号模式**：中继创建 / 手动配置 二选一；手动模式下填写邮箱地址与密码（存入 DSH 凭据，不进配置文件），并可选填自定义 **IMAP/SMTP 服务器、端口与加密方式**（留空则由核心按域名自动配置，改完建议删除重建确保生效）；
- **中继列表**：每行一个域名，默认 `cm.project26.cc`；这是给新建账号 / 之后应用用的配置列表，只从这里删一行不会移除当前 profile 里已经存在的 transport——要真正增删正在用的中继，用状态卡上的「修改」弹窗；
- **本地消息保留**：天数输入（默认 2 天，0 = 永久），控制消息何时从本机删除；
- **空间占用与一键清理**：显示插件数据目录（`~/.dsh/deltachat`）的总大小与分类（消息数据库、数据库日志、附件、旧备份、状态与配置、命令队列、其他）。「一键清理」会通过 core 删除每个聊天较早的可见消息（保留数量可配置，默认每聊天 50 条可见消息与当前 `.xdc` 实例）、清掉隐藏的小程序快照邮件和旧实例、每个在线实例只留最近若干条快照（默认 3 条），并删除回收站残留与升级前备份，再 checkpoint + VACUUM 压缩数据库；账号、白名单、聊天绑定、状态和当前小程序实例保留，机器人会短暂重启。默认开启「每日自动清理」：启动时与之后每天检查，占用超过 5 MB 且距上次清理满 24 小时时自动执行同样的清理；保留条数可在卡片里调整。数据来自 `/dsh-deltachat/storage`（GET 读取占用；POST 执行清理，需同源）；
- **允许的联系人**：白名单增删（指纹 + 名字），并列出**等待授权**的联系人，一键「允许」；
- **危险操作**：「删除账号并重建」两步确认——删除本机账号并重新创建，地址和密钥改变、聊天绑定清除、允许列表保留，手机需重新扫描邀请。

同一套「删除重建」操作也通过命令行提供：`dsh-deltachat reset`。状态数据走插件自己的本机路由（`/dsh-deltachat/status`，仅回环地址可访问），配置写入走 DSH 标准设置通道，改动即时生效。

## 配置

| 字段 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 机器人是否启用 |
| `accountMode` | `relay` | 账号方式：`relay`（中继创建）或 `manual`（手动配置已有账号） |
| `setupDone` | `false` | 是否已完成首次运行的账号方式选择；`false` 时机器人等待引导，不创建账号 |
| `language` | `auto` | 插件设置页的界面语言：`auto` 跟随 DeepSeek Harness，`zh` 简体中文，`en` English；默认 `auto`，无法判断或语言不受支持时回退中文 |
| `imapServer` / `imapPort` / `imapSecurity` | `''` / `0` / `automatic` | 手动账号的自定义 IMAP 服务器、端口与加密（`automatic`/`ssl`/`starttls`/`plain`）；留空由核心按域名自动配置 |
| `smtpServer` / `smtpPort` / `smtpSecurity` | `''` / `0` / `automatic` | 手动账号的自定义 SMTP 服务器、端口与加密；留空由核心按域名自动配置 |
| `deleteDeviceAfterDays` | `2` | 本地消息保留天数（core 的 `delete_device_after`）：N 天后从本机删除消息，`0` = 永久保留；设置后对已存消息同样生效 |
| `autoCleanup` | `true` | 自动清理：启动时与之后每天检查一次，占用超过 5 MB 且距上次清理满 24 小时时执行同样的清理 |
| `cleanupKeepMessages` | `50` | 每次清理时每个聊天保留的最近可见消息条数 |
| `cleanupKeepUpdates` | `3` | 每次清理时每个在线小程序实例保留的最近快照条数 |
| `displayName` | `DSH` | 在 Delta Chat 里显示的名字 |
| `avatar` | | 用作机器人头像的图片绝对路径 |
| `relays` | `[cm.project26.cc]` | chatmail 中继，按域名给出。加进来的中继会加入 profile；从这里删掉的中继仍留在 profile 里 |
| `allowedUsers` | `[]` | 形如 `{ fingerprint, name }` 的条目 |
| `peopleFile` | | 含 `deltachat_keys` 对象的 JSON 文件，把指纹映射到名字，用于会话标题 |
| `cwd` | DSH 的目录 | 新会话开始的目录 |
| `agentPreset` | | 新会话使用的预设；留空用默认 |
| `mirrorTurns` | `true` | 是否显示在别处发起的轮次 |
| `showCost` | `true` | 回答末尾附本轮用量与费用（需装 `@local/dsh-token-cost`） |
| `busyMessages` | `steer` | `steer` 或 `queue` |
| `transcriber` | `dsh` | `dsh`、`command` 或 `off` |
| `transcribeLanguage` | | DSH 语音转写的语言提示 |
| `transcribeCommand` | `[]` | 程序和参数；`{file}` 代表录音文件 |
| `ffmpegPath` | `ffmpeg` | 解码音频供 DSH 语音转写使用；建议填 `ffmpeg.exe` 的绝对路径（装完重启 DSH 后默认 PATH 也可用） |

所有字段都实时生效，改动无需重启 DSH。中继、名字和头像立即生效。

尽量选中继你预期会长期在线的；[chatmail 中继列表](https://chatmail.at/relays) 里有很多。中继在约 90 天没有登录后会删除账号，而一直运行的机器人不会让这种情况发生。

## 截图

> 截图使用虚构的演示账号和聊天内容，不含真实用户数据。

<p align="center">
  <img src="docs/screenshots/mini-app-chat-zh.png" width="300" alt="紫鲸小程序聊天界面（演示数据）" />
  <img src="docs/screenshots/mini-app-stats-zh.png" width="300" alt="紫鲸小程序会话统计（演示数据）" />
  <img src="docs/screenshots/mini-app-settings-zh.png" width="300" alt="紫鲸小程序语言与主题设置（演示数据）" />
</p>

## 谁可以和它说话

默认没人可以，除非你允许。只有 `allowedUsers` 里列出的密钥才会得到机器人的回复；其他人都被忽略，什么也收不到。识别一个人靠的是**密钥指纹**，不是地址——因为对方增加或更换中继时地址会变。

要给自己授权，先给机器人发一条消息，然后查询它忽略了哪些联系人：

```sh
dsh-deltachat status          # "pending" 列出被忽略的联系人及其指纹
dsh-deltachat allow "3C1F 9E0A 5B7D 2468 ACE0 1357 9BDF 0246 8ACE 1357" --name Alex
```

`allow` 通过 DSH 的配置编辑器写入，和你手动在设置页面改的效果一致。也可以直接写进 profile：

```yaml
- id: deltachat-bot
  config:
    allowedUsers:
      - fingerprint: 3C1F9E0A5B7D2468ACE013579BDF02468ACE1357
        name: Alex
```

你自己的指纹就是自己 Delta Chat 账号邀请链接里 `#` 后面的部分。如果你想让机器人主动发起聊天，在你的密钥被允许之后，把你的邀请链接交给它：

```sh
dsh-deltachat join "https://i.delta.chat/#3C1F9E0A...&a=you%40relay.example&n=Alex"
```

Agent 收到的每条消息开头，都有一行由机器人根据已验证密钥生成的前缀，例如 `[Alex 的消息(10, 42)]`：名字取自白名单，括号里是聊天 id 和消息 id（回复、引用、`deltachat_send` 都靠它们寻址）。指纹不再出现在这一行里——它只用于授权和识别身份，需要查的时候用 `/id`。消息正文里的任何文字都无法伪造这一行。

## 聊天与会话

- 一个聊天里的第一条消息会在 `cwd` 下创建一个新会话。你用机器人创建的每个群都有自己的会话，类似单独的话题。
- 一个会话可以由多个聊天共用（比如手机和电脑各有一个和机器人的聊天）：在另一个聊天用 `/sessions` 选中它，只是把这个聊天也加进去，不会再把它从原来的聊天拿走。回答会发到所有绑定它的聊天；提问和工具审批也会在每个聊天里各问一遍，聊天或小程序里先回的就算谁答的。
- 会话标题采用 `DeltaChat-<person>-<task>` 格式：`person` 是聊天对象（群聊则是群名），`task` 是 DSH 生成的对话标题，或存在标题之前的聊天名。名字优先取 `peopleFile`，其次取 `allowedUsers`，最后取对方的 Delta Chat profile。
- Delta Chat 没有“正在输入”指示，所以机器人一收下你的消息就给它加 ⏳ 反应（reaction），回答发出后再去掉（轮次失败、被停止、重启后也同样会清理）。
- 如果消息到达时已有轮次在运行，它会并入该轮次（和 Web 界面一样，`busyMessages: steer`），并显示 👀 直到该轮次结束。若设为 `busyMessages: queue`，它会等当前轮次结束再处理，期间保持 ⏳ 直到自己的轮次被回答。
- 在别处发起的轮次（定时任务、Web 界面）也会出现在聊天里，除非关掉 `mirrorTurns`。
- 装了 `@local/dsh-token-cost` 插件时，回答末尾会带一行本轮用量与估算费用，例如 `用量 12.3k tok · 本轮消费 ≈ ¥0.0021`，数值取自该插件的 `tokenCost` 会话投影（和 Web 界面输入框旁那颗小药丸同源）。没装该插件、或把 `showCost` 设为 `false`，就不追加这一行。小程序里同一数值显示在回答操作栏，格式更短：`12.3k · ¥0.0021`（不写 `tok`、`本轮` 和 `≈`）。
- 轮次结束时，回答以纯文本返回：Delta Chat 的聊天文本不渲染 Markdown，所以机器人会把它转成可读文本（小程序的回复气泡会按 Markdown 渲染）。Agent 交付的文件、以及回答里内联的本地图片，都会作为文件发送。若回答恰好是 `[SILENT]`，则什么都不发。
- 你发的图片会以图片形式传给模型；其他文件作为附件。语音消息会由 DSH 的语音转写服务（或你指定的命令，见 `transcriber`）转成文字，并把原音频一并附上。`dsh` 模式需要 `ffmpegPath` 指向 **ffmpeg**（绝对路径最稳妥），且**首次转写会下载本地 SenseVoice 模型**（约 1–10 分钟，期间消息显示 ⏳）。转写失败也不会丢消息：会附上原因和音频。
- 当 agent 在一个轮次里启动助手（子 agent）时，聊天里会有一条状态消息，列出它们的模型与运行时长，并随着它们启动、结束就地编辑；`/agents` 可按需列出该会话的助手及其最后的报告。
- 引用一条消息会告诉 agent 你在回复什么。对机器人消息添加反应会存进会话，但不会触发轮次。
- 当 agent 提问时，选项以编号列表显示；小程序（v2.39+）会把这些选项渲染成可直接点击的按钮（单选一点即答，多选勾选后点「确认选择」），也可以继续用数字、选项文字或自己的话回答，聊天与小程序里都可以（小程序里的回答会优先作为待处理问题的答复，`/allow`、`/deny` 等斜杠命令也会执行）。需要审批的工具在小程序里同样有「允许 / 拒绝」按钮，也仍等待 `/allow` 或 `/deny`。

## 手机小程序（webxdc）

聊天里发 `/app`（或在命令行 `dsh-deltachat send --chat <id> --file dsh-deltachat.xdc`），机器人会把随包的 **`dsh-deltachat.xdc`** 小程序发进该聊天；点消息上的 **Start** 打开，得到一个类手机 App 的界面，和文字聊天驱动**同一批会话**：

- **聊天视图**：气泡式收发，发送是乐观的（先本地显示 ⏳，6 秒没确认自动同 id 重发一次，再没确认标红可点按重发）；机器人的长回答气泡统一到同一最大宽度，短回答仍按文字收缩；每条回答的操作栏带精简**用量**（`12.3k · ¥0.0021`，来自 `tokenCost` 投影），并有「全屏」按钮打开阅读模式（只显示当前回答，隐藏小程序的顶栏和输入底栏，右下角悬浮「退出」）；顶栏是会话标题 + 连接状态圆点和版本号；有等待批准的工具请求或提问时会在输入框上方提示；收到消息或图片加载让高度变化时，只有原本在底部才继续跟随，向上滚阅读时不会被拉回；
- **启动加载**：`#boot` 覆盖层直接写死在 HTML 里，脚本还在解析时就能显示，不再是白屏。渲染或更新处理里抛出的错误会结束等待，在启动页显示「小程序出错：…」和一个「重试」按钮（`window.onerror`/`unhandledrejection` 也接进去），不会永远转圈；状态页新增「小程序实例」一行，显示当前实例消息号和最近一次切换（收到新消息 / 旧实例仍在发更新 / 消息已删除）及时间，方便定位“一直在加载”这类问题。它依次显示「正在等待 Delta Chat 接口 → 正在连接机器人 → 正在请求会话状态 → 已收到状态，正在渲染」，并给出已等待时间；第一份快照到达时显示接收到的字节数、速率和总耗时（例如 `已接收 84 KB · 21 KB/s · 4.0 s`），随后淡出。比例只用**上一次启动**的真实耗时与状态大小做参照显示 `预计 63%`（取值 4–96%，快照落地才到 100%），没有参照时用不确定的滑动条纹，不估算假进度。有本地缓存时先渲染缓存内容并立刻收起覆盖层；客户端始终没注入 webxdc 接口的，20 秒后自动收起，让顶栏显示真实错误；
- **头像与 Markdown**：每个发言人连续气泡的第一条带圆形头像——紫鲸用内置图标；1:1 聊天的用户头像用其 Delta Chat 资料图（快照的 `user.avatar`），没设头像时显示名字首字。头像一半嵌在气泡顶边的半圆缺口里、一半在外，留 4px 缝，缺口转角 R6 圆角。消息按常见 Markdown 渲染：标题、粗/斜体/删除线、行内与围栏代码、链接、引用、列表 / 任务项、分隔线、表格。回答里内联的本地图片（`![alt](绝对路径)`）会作为气泡内图片显示；点图进入大图查看并按需加载原图。
- **输入卡片**：模型、推理强度、访问模式和上下文开关收在输入卡片底行（点开仍是底部弹层选择器，和 `/model` / `/effort` / `/mode` 走同一套逻辑）；左侧是 `＋` 和图片，麦克风在最右、发送键左边。卡片下方最右侧是只有圆环和百分比的上下文按钮，点开显示「上下文已用」百分比、`~已用 / 窗口`、三段占用条和「系统提示词 / 工具定义 / 对话消息」各自的 token 数；旁边的数据库图标是累计 Token 用量，按钮上紧凑显示 `846M tok · 98%`（不写缓存命中文字），点开显示精确总量、缓存命中、未缓存输入、缓存读取、输出；若装了 token-cost，旁边只显示金额（如 `¥44.041`，不写「累计消费」和约等号）。发送键在运行中且空输入时变成停止方块，输入文字后恢复发送；占位提示随 `busyMessages` 显示「插入本轮」或「排队」。
- **会话统计**：输入卡片下方、Token 用量按钮之前有一个紧凑统计按钮，收起时只显示**仪表图标和输出速度**（如 `88 tok/s`，不显示标签或轮次，节省空间）；点击打开「会话统计」，显示「141 轮 2924 步」、模型用时、工具调用用时、首 token 平均（TTFT）和输出速度（TPS）。口径与 DSH 自己的会话统计一致，数据来自 `sessionStats` 投影。
- **实时通道与实时思考（思考为可选，实验性）**：小程序（v2.38+）在 1:1 聊天里自动连接 webxdc realtime 通道（`joinRealtimeChannel()`）并完成 `hello` / `ready` 握手。连接后，轮次进行中的进度类状态（助手步骤、工具、计划、待办、统计等）以**临时快照帧**走实时通道：只更新当前页面，不写入状态更新、快照或缓存；关键事件（轮次开始/结束、用户消息、会话标题、交付文件、系统消息）以及命令和回答仍走持久 update 通道。没有实时连接时，进度退回到持久通道但有较长合并间隔（默认 20 秒一条）。设置页的「实时思考（P2P，实验性）」开关默认关闭，只控制是否显示思考内容：开启后在「思考中…」旁显示「实时 · P2P」，并把 DSH `agent/assistant-stream` 的 reasoning 增量显示在可展开的思考区（默认折叠，点开看）。增量约每 120ms 合并一帧，带 `attemptId` 和只属于该次尝试的序号；发现丢帧就停掉这段残缺内容，不把它当成完整思考。同一轮里多个 DSH 步骤会以空行追加到同一个面板；失败重试只撤回它自己那一段。接口不存在、握手失败、心跳超时、小程序切后台、切换会话或本轮结束时，都会回退到原来的 update 快照。只对 1:1 聊天启用。**思考内容只存在于当前页面的内存里**，不写入 `state.json`、快照或聊天记录；开关保存在这台设备小程序的 `localStorage` 中，不随快照同步到其他设备。
- **发图片 / 语音 / 文件**：paperclip 按钮选图片（可一次选多张，按选择顺序加入附件；超过 webxdc update 大小上限时自动缩小并转成 JPEG），麦克风按钮点一下开始录音、再点发送（或点 ✕ 取消）。选择后先在输入卡片里显示缩略图、语音时长和发送中状态，可以移除，再点发送；图片作为 image 附件进入会话，语音走和聊天语音一样的转写流程并附上原音频；输入框里的文字会成为这次发送的说明。一次发送多个附件时，小程序按原顺序给每个 `upload` 标上批次号和序号；机器人收齐全部附件后才合并成一条带说明的提示（图片依次标为 `Picture 1/N`、文件标为 `File 1/N`），任何一张没到齐都不会把半批发给智能体。超时会提示重新发送；只有一张附件时仍走原来的单次路径。点发送后附件会立即作为本地消息气泡出现（图片直接预览），右下角显示发送中；失败会显示原因并可点按重试，成功的快照到达后替换本地气泡。图片上传内部的 `[Picture … from the DSH mini-app]` 占位文字不会显示在气泡里。上传的数据以 base64 装进 webxdc `upload` action，按 action id 去重/回执。`＋` →「发送文件」可选择任意文件（可一次选多个，也可与图片、语音混在同一批）。小于单条 update 上限的文件按普通 `kind: 'file'` 上传；更大的文件会按 base64 4 字符对齐拆成最多 64 片，共享同一个 action id，由 `upload-chunks` 收齐全部片段后才还原并走同一批次/提交流程；缺片超时会提示重新发送，不会把半份文件交给智能体。单片仍受 webxdc `sendUpdateMaxSize` 限制；单文件上限约为该值 × 64 × 3/4，实际以手机返回的值为准。
- **回答操作 / 待办 / 时间线**：每条回答下都可以复制 Markdown 原文、点「全屏」、查看精简用量（有费用投影时）；全屏按钮在原来的重试位置（复制之后）。全屏只显示这条回答并可滚动，小程序的顶栏与输入底栏都隐藏，右下角悬浮「退出」；输入卡片上方的自适应条会自动判断：有 DSH 时间线任务树时显示当前树的进度，否则显示待办折叠条（首次出现自动展开，显示进度与当前项）。右上 `…` → 时间线也会自动切到 DSH 时间线：显示任务树、状态、进度、定时报告和讨论；点任务可看详情、请求暂停/继续、设置 P0–P3 优先级或添加批注，批注同时会作为消息发给智能体；也可以确认后移除任务树。没有任务树时仍显示待办和当前会话的轮次摘要。DSH 的实验性时间线插件启用后会被自动识别，无需在小程序里另设开关。
- **语音气泡**：语音消息（聊天里发的或小程序录的）显示成气泡：麦克风徽章、「语音消息」+ 时长、转写 chip、正文是转写文本，下面一行小注说明谁转写的 / 没有识别到语音 / 未转写；不再显示原始的 `[Delta Chat voice message …]` prompt 头。
- **PC 端录音**：Delta Chat 桌面版目前不给 webxdc 麦克风权限（直接拒绝，不弹系统提示）。小程序会弹出「无法录音」说明并提供「选择音频文件…」后备（选 audio/* 文件发成语音上传，需在单条 update 大小上限内的短录音）；手机端照常由系统弹权限、直接录音。
- **左栏**（左上角）：DSH 风格的会话抽屉——按工作区分组列出会话，当前会话标 ✅、别的聊天也在用的标 🔗（选中只是加入共享，不会把会话从原来那个聊天移走），点一行即让本聊天使用那个会话，每组第一行是「新会话」；左栏底部有「插件」和「设置」；
- **插件 / 设置**：宿主提供 `pluginManager` 时可在左栏打开插件页，浏览已安装与官方目录、启用/停用 bundle、安装目录中提供的插件（不接任意本地路径，不能关闭 dsh-deltachat 自己）；否则不显示插件入口。设置页包含**界面语言**与**主题**：界面语言可选「跟随 Delta Chat 的语言」（默认，读取 webxdc 的 `navigator.language`，无法判断时用中文）、简体中文或 English；主题为**浅色 / 护眼米色 / 深色**。选择立即生效并按聊天记住；
- **新建会话向导**：菜单「新会话」或会话列表里的「新会话」会打开一个弹层——先选**工作区**，再选**模式**（Agent 预设：标准模式 / 聊天模式 / PTC 模式 / 极简模式 / 创造模式等），点「开始新会话」后，下一条消息就在所选工作区按所选模式创建会话；工作区列表下方的「添加工作区…」可以输入电脑上已有目录的绝对路径并直接登记到 DSH 工作区列表（目录不会自动创建）；
- **会话操作**：会话列表每行末尾有 ⋯ —— 置顶 / 取消置顶、重命名、归档 / 取消归档、删除（二次确认）。置顶的会话排最前（带图钉），归档的在列表底部「已归档」折叠区，可取消归档；删除会连 DSH 的会话文件一起删掉（运行中的会话不允许删）。切换会话时顶部会有「正在加载会话…」进度条，输入框及发送相关控件会暂时禁用，直到新会话快照到达（失败回执或超时也会恢复）；列表点击按稳定会话 id 而不是序号提交。打开会话列表会立即请求新快照，电脑端归档/取消归档以及会话出现/移除事件也会触发刷新；点到已被电脑端归档或删除的旧行会提示并刷新列表，不会把旧行号误对应到当前列表里的另一个会话。
- **上下文开关**（聊天模式）：输入卡片底行的 `context-injection` 图标。点它「关闭上下文」，之后模型就看不到之前的对话（每次只看到当前这条消息）；再点可以从「全不加入 / 全加入 / 只有最新 1 轮」里选一种来恢复上下文。
- **＋ 菜单与右上菜单**：`＋` 打开「添加与指令」——发送图片、发送文件、录音、目标、计划模式、会话、模型、推理强度、访问模式、上下文开关、压缩上下文（先确认再 `/compact`，运行中不可用）、状态、消息显示、全部指令、关于；「目标」可查看/编辑/暂停/继续/清除当前 goal。右上 `…` 是对话 / 时间线 / 状态 / 消息显示 / 关于。
- **消息显示**：设置按聊天保存在 `state.json` 的 `webxdcPrefs`，分为三项独立位置：**回答显示**（默认两处都显示）、**通知显示**（默认只聊天页）、**文件显示**（默认只聊天页）；每项可选「两处都显示 / 只在小程序显示 / 只在聊天页显示」。另有「显示处理过程」（默认开）控制用户消息上的 ⏳/👀 和子助手进度；实时思考仍是设置里的独立实验开关。命令与按钮的**直接回执只回到触发处**；提问与审批的完整正文、会话切换/目标/上传/镜像提示、智能体主动发的文字等按「通知显示」走。超过 5MB 的文件始终发到聊天页，并在小程序显示不可下载的提示。Web / Telegram 发来的消息在小程序只显示原始用户气泡，不再额外重复一条「来自 Web / Telegram」通知；聊天页的通知仍保留。
- **文件卡片**：机器人发给你的文件按「文件显示」出现在聊天页、小程序或两处。≤5MB 的小程序卡片可以「下载」（按需通过 webxdc update 分片取回，校验大小和 SHA-256）和「转发…」（客户端支持 `window.webxdc.sendToChat` 时由用户选目标聊天并确认发送，不会静默转发）；>5MB 的卡片只有提示，实际文件在聊天页。文件显示只影响之后产生的新文件；`/app` 发的 `.xdc` 与 `/fork` 的群介绍消息属于命令副作用，不受文件显示影响。文件卡片会和消息、通知按各自的时间合并，不会把旧图片固定在最新消息后面。
- **收到的图片**：会话里的图片会以压缩缩略图显示在气泡内，点开后按需加载并显示原图，不再只放大 320px 的缩略图；机器人发来的图片文件卡会自动下载并直接显示成图，点图同样看原图，下载/转发仍可从卡片进行。保留最近 4 张、总字符预算内，其余只记数量。

可靠的状态和动作走 webxdc 的 **update 通道**：每条都是这个聊天里**端到端加密**的普通 Delta Chat 消息，不需要额外网络权限（webxdc 沙箱禁止应用直接联网）。机器人推送的是带序号的**全量状态快照**（会话、最近消息、状态），小程序按序号丢弃乱序包；发送的动作带唯一 id，机器人按 id 去重并在快照里回执（`acked`），因此重发是安全的。为避免刷屏，持久快照只在**关键事件**（轮次开始/结束、用户消息、会话标题、交付文件、系统消息）或机器人输出时推送（静默 1 秒后推、最快 4 秒一条）；轮次内的大量进度变化走 realtime 通道，没有实时连接时最多每 20 秒落一条持久快照。单条持久快照最多 90 KB、40 条消息，超出时丢最旧的。**realtime 通道**同时承载临时的进度快照帧和可选的实时思考：进度帧与思考帧都不保存、不回放；关键状态、命令与最终回答仍以 update 通道为准。它使用 Delta Chat 基于 Iroh 的 P2P 网络；打洞失败时 Iroh 可以经中继转发已经端到端加密的流量，且 webxdc API 不会告诉我们实际走了哪条路径。

改了 `webxdc/index.html`、`webxdc/realtime.js`、`webxdc/markdown.js` 或 `manifest.toml` 后用 `webxdc/build.ps1` 重新打包（要求条目名恰好是平铺的 `index.html`、`realtime.js`、`markdown.js`、`manifest.toml`、`icon.png`）。

### 命令

以消息形式发送这些命令；Delta Chat 应用会让它们可点击。

| 命令 | 作用 |
|---|---|
| `/help` | 列出命令 |
| `/new` | 在此开始一个新会话；旧会话留在 DSH 里（正在运行的轮次不会停） |
| `/stop` | 停止正在运行的轮次；只是切换会话不需要它 |
| `/clear` | 丢弃会话队列里还在等待的消息 |
| `/status` | 机器人、中继和会话状态 |
| `/current` | 显示本聊天的会话 |
| `/last [1-5]` | 显示最近的回答 |
| `/agents` | 列出本会话的助手及其最后的报告 |
| `/sessions` | 列出工作区；`/sessions 2` 显示工作区 2 的会话；`/sessions 2 3` 把会话 3 接入本聊天（`0` 表示开新会话）。**轮次运行中也能切**：旧会话继续在后台运行，它的回答留在旧会话里、不会发到这个聊天 |
| `/workspace <n>` | 在工作区 n 里开一个新会话 |
| `/fork [name]` | 新建一个包含相同成员的群，并在那里 fork 出会话 |
| `/rename <name>` | 群聊里改群名；单聊里改会话标题 |
| `/goal …` | 目标操作：`/goal <objective>`、`/goal edit <objective>`、`pause`、`resume`、`clear` |
| `/menu` | 一起查看模型、推理强度、访问模式与上下文 |
| `/model` | 列出 provider；`/model 2` 列出该 provider 的模型；`/model 2 5` 选定一个 |
| `/effort`、`/mode` | 用同样的方式选择推理强度与访问模式 |
| `/context` | 会话的上下文占用 |
| `/allow`、`/deny` | 回答正在等待的工具审批 |
| `/invite` | 显示机器人的邀请链接 |
| `/id` | 显示你的密钥、机器人的密钥和聊天 id |
| `/ping` | 检查机器人是否响应 |
| `/restart` | 重新连接 Delta Chat |
| `/app` | 把小程序（webxdc）发到本聊天 |
| `reset`（命令行） | `dsh-deltachat reset`：删除本机账号并重建 |

以 `/` 开头但**不匹配**上面任何命令的消息（例如一个路径 `/home/...`）会作为普通文本进入会话。

## 从脚本、agent 和别的插件发送

其他插件通过 `deltachatChats` Host 服务发送：

```js
await ctx.get('deltachatChats').send({
  to: 10,                       // 聊天 id（聊天里发 /id 可以看到）
  text: 'Build finished',       // Markdown，会被转成纯文本
  files: ['/abs/path/log.txt'],
  from: { job: 'nightly build' }, // 或者 { sessionId } 或 { label }
  replyTo: 42,                  // 可选：引用一条消息
})
```

重试也救不了错误会带 `retryable: false`。这条消息也会记进与该聊天绑定的会话里（不会启动轮次），这样 agent 知道它发出过；如果对方之后引用它，agent 能看出是哪个 job 或会话发的。`chats()` 列出绑定到会话的聊天，`invite()` 返回邀请链接。

Agent 可以用 `deltachat_send` 工具，它提供同样的选项（外加 `reaction` 来给消息加反应）。会话自己的回答本来就会发到它的聊天，所以该工具**拒绝**会话向自己绑定的聊天发纯文本，避免回答重复；带文件发送时附带的文本也不会在回答里重复。命令行：

```sh
dsh-deltachat send --chat 10 --job backup "Backup done"
dsh-deltachat send --chat 10 --file /tmp/report.pdf
dsh-deltachat react --chat 10 --reply-to 42 👍
dsh-deltachat chats
```

命令行通过 `$DSH_HOME/deltachat` 下的 spool 目录与运行中的机器人通信，不需要访问 DSH 网络。DSH 停止时发出的消息会在此排队，机器人启动后送达。

## 文件存放在哪

所有东西都在 `$DSH_HOME/deltachat/` 下：

- `accounts/`：Delta Chat profile，包含机器人私钥和消息库。不要放进你无法控制的共享备份；迁移 DSH 时也要保留它，否则机器人会换新地址和密钥，别人得重新扫码。
- `state.json`：聊天到会话的绑定、被忽略的联系人、以及 job 和会话发出的消息日志。
- `status.json`：机器人的状态和最近一次错误，用于诊断。
- `invite.txt`、`invite.svg`：邀请链接及其二维码。
- `spool/`：来自命令行的请求。

机器人的日志行会出现在 DSH 输出中，前缀为 `[dsh-deltachat-bot]`。

## 更新与移除

像普通 DSH 插件一样更新。每个发布都会把 Delta Chat 核心锁定在一个测试过的版本。

要移除它，先从 DSH 里移除这个 bundle，然后删掉 `$DSH_HOME/deltachat/`（除非你想保留机器人的身份）。和它聊过的人可以在自己应用里删除该聊天。

## 排障

- **机器人不回复。** `dsh-deltachat status` 会显示它是否在运行，并列出被忽略的联系人；最常见的原因是 `allowedUsers` 里少了对应条目。DSH 日志里有前缀为 `[dsh-deltachat-bot]` 的行。
- **“no relay could create the Delta Chat profile”。** `relays` 里的中继都不可达或不接受新账号。从[中继列表](https://chatmail.at/relays)换一个试试。
- **Core 停止。** 机器人会以递增延迟（5 秒到 5 分钟）重启它，并记录停止原因。

## 开发

```sh
npm install
npm test          # 单元与桥接测试，使用假的 core 和假的 Host
npm run e2e       # 真实中继：一个机器人和两个一次性账号，结束后全部删除
```

每次 `npm run e2e` 都会在公共中继上创建新账号；只在消息处理或核心变更时跑，不要反复跑。可用 `E2E_BOT_RELAYS` 和 `E2E_TESTER_RELAY` 选择其他中继。

### 发布（CNB 流水线）

推送 `v<version>` tag 会自动跑 [.cnb.yml](.cnb.yml) 的 `tag_push` 流水线：校验 tag 与 `package.json` 的 `version` 一致（`v1.2.1` ↔ `1.2.1`）→ 跑全部测试 → `node scripts/build-xdc.mjs` 构建 webxdc 小程序 → 分别打包 Windows x64 / Linux x64 离线包 → `git:release` 创建 Release → `cnbcool/attachments` 把产物挂成 Release 附件 → `tencentcom/git-sync` 把 `main` 和 tag 同步到 <https://github.com/imysl0/DSH-DC-Bridge>（凭据来自 `linshi-2026/env` 的 `GIT_USERNAME` / `GIT_ACCESS_TOKEN`）。GitHub 侧收到 tag 后，[.github/workflows/release.yml](.github/workflows/release.yml) 在 `ubuntu-latest` 上用同样的脚本再打包一次，并用 `gh release` 发布同名 GitHub Release。

```sh
git tag v1.2.1
git push origin v1.2.1
```

| Release 附件 | 说明 |
|---|---|
| `dsh-deltachat-<version>-offline-win-x64.zip` | Windows x64 离线包，内置 `@deltachat/stdio-rpc-server-win32-x64` 核心 |
| `dsh-deltachat-<version>-offline-linux-x64.zip` | Linux x64 离线包，内置 `...linux-x64` 核心 |
| `dsh-deltachat-<version>.xdc` | webxdc 小程序，**平台无关**的单独文件（两个离线包里也各带一份） |
| `SHA256SUMS.txt` | 上述文件的 SHA-256 |

**离线包必须区分平台**：`@deltachat/stdio-rpc-server` 的 Delta Chat 原生核心按 `os-arch` 分 npm 包（win32-x64 / linux-x64），`node_modules` 里的二进制不能混用；插件 JS 和 `.xdc` 本身不分平台。小程序可以单独下载 `.xdc` 发送/打开，不必重装插件。

## 许可

MIT。Delta Chat 的核心包使用 MPL-2.0。
