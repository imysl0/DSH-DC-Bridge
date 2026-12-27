# dsh-deltachat 安装指南 / Installation

用 Delta Chat 在手机上操控 DeepSeek Harness。装好后，你给机器人发消息就等于给 DSH 下达任务，回答、图片、文件会回到手机。

Talk to your DeepSeek Harness sessions from Delta Chat on your phone.

---

## 一、准备 / Prerequisites

| 项目 | 要求 |
|---|---|
| DeepSeek Harness | 整个 `0.4.x`（含 alpha/beta/rc 与后续小版本，实测 `0.4.0-rc.1`）；兼容 `0.3.0-rc.1` 起的 `0.3.x` |
| Node.js | 22 或更高（DSH 自带运行时通常已满足） |
| Delta Chat | 手机或电脑版任意一个，用于扫码和收发 |
| ffmpeg | **可选**，仅本地语音转写需要；Windows 可 `winget install Gyan.FFmpeg`，Linux `apt install ffmpeg` |

---

## 二、安装 / Install

### 方式 A：目录安装（推荐）/ From a folder

1. 把压缩包解压，得到 `dsh-deltachat/` 文件夹（放在哪都行，例如 `~/plugins/dsh-deltachat`）。
2. 打开 DSH Web 界面 → **Plugins** → **Add plugin** → 选择该文件夹。
3. 等待安装完成：Plugins 里出现 `dsh-deltachat`，**Settings** 里出现 **Delta Chat** 分区。

### 方式 B：tarball / From the tarball

```sh
dsh plugin --profile "$DSH_PROFILE" add ./dsh-deltachat-1.11.19.tgz
```

依赖（`@deltachat/stdio-rpc-server`、`@deltachat/jsonrpc-client`、`@deepseek-ai/schemastery`）由 DSH 插件管理器自动安装，**不需要**手工 `npm install`。

---

## 三、首次启动 / First start

1. 打开 **设置 → Delta Chat**，在引导里选择账号方式：
   - **中继创建**：自动在 chatmail 中继上创建新地址（默认 `cm.project26.cc`，可改）；
   - **手动配置账号**：用已有邮箱地址 + 密码登录，可自定义 IMAP/SMTP 服务器。
2. 状态卡出现 **地址** 和 **邀请二维码**。
3. 手机 Delta Chat → 新建聊天 → 扫码。
4. 给对方发一条消息，然后在设置页 **「等待授权」** 里点 **允许**（或命令行 `dsh-deltachat allow <指纹> --name <名字>`）。

> 安全模型：白名单按 **OpenPGP 密钥指纹** 授权，不在名单里的人会被**静默忽略**（连已读回执都不回）。

---

## 四、日常使用 / Using it

手机里直接发消息即可：

| 功能 | 说明 |
|---|---|
| 发任务 | 普通文字消息就是给会话的指令 |
| 图片 | 直接发图，模型能看图回答 |
| 语音 | 自动转写（本地 SenseVoice，首次下载模型约 1–10 分钟） |
| 命令 | `/help`、`/status`、`/stop`、`/new`、`/model`、`/goal` 等 |
| 进度 | 工作反应 ⏳/👀，子 agent 状态消息，`/last` 查看最近回答 |

设置页还可管理：启停机器人、中继列表、白名单、邀请二维码、**本地消息保留天数**（默认 14 天，0 = 永久）、**删除账号并重建**。

---

## 五、数据与卸载 / Data and removal

- 所有数据在 `$DSH_HOME/deltachat/`（账号密钥、消息库、邀请、队列）。
- 迁移 DSH 时请一并保留该目录，否则地址和密钥会变，手机需重新扫码。
- 卸载：从 Plugins 移除 `dsh-deltachat`，再删除 `$DSH_HOME/deltachat/`。

---

## 六、常见问题 / Troubleshooting

**机器人不回复？** 设置页看「等待授权」里是否有你；或 `dsh-deltachat status` 查看状态与被忽略的联系人。

**提示没有可用中继？** 换一个 [chatmail 中继](https://chatmail.at/relays)，填进中继列表。

**语音没转写？** 检查 `ffmpegPath` 是否指向真实 ffmpeg；首次使用需等待模型下载。

**设置页写入没反应？** 该 DSH 版本偶发 HMR 事务占用，重启 DSH 即可。

---

MIT License。Delta Chat 核心包为 MPL-2.0。
