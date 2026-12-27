# 内网 / 离线安装说明（Offline install）

这个包是 **离线版**：Delta Chat 原生核心（`deltachat-rpc-server`）和全部运行时依赖都已装进 `node_modules/`，**安装时不需要访问 npm 或 GitHub**。打包时已去掉只在类型检查/生成时使用的 TypeScript 等包，运行不需要它们。

This is the **offline bundle**: the Delta Chat core binary and every dependency are vendored inside `node_modules/`, so installation needs no network access.

适用于 DeepSeek Harness 整个 `0.4.x`（含 alpha/beta/rc 与后续小版本，实测 `0.4.0-rc.1`；也兼容 `0.3.0-rc.1` 起的 `0.3.x`），Node.js 22 或更高。

---

## 版本选择 / Which archive

Release 里有两个平台的离线包（文件名里的 `<version>` 是 `package.json` 的版本，如 `1.2.0`）：

| 平台 | 文件 | 内置核心 |
|---|---|---|
| Windows x64 | `dsh-deltachat-<version>-offline-win-x64.zip` | `@deltachat/stdio-rpc-server-win32-x64` |
| Linux x64 | `dsh-deltachat-<version>-offline-linux-x64.zip` | `@deltachat/stdio-rpc-server-linux-x64` |

还有单独的小程序文件 `dsh-deltachat-<version>.xdc`（平台无关，两个离线包里也各带一份）。

> 两个平台的离线包不能混用：内置的 Delta Chat 原生核心是平台相关的。
> 版本说明：内置核心是自建的 `2.74.0-unencrypted.1`（`linshi-2026/deltachat-core-rust` 的 `restore-unencrypted` 分支，恢复未加密聊天）；该分支只构建 `win32-x64` 与 `linux-x64`，Windows ARM 机器请用 x64 版（系统会以 x64 模拟运行）。

---

## 安装 / Install（三步）

1. **解压**，得到一个 `dsh-deltachat/` 文件夹，放到目标机器任意位置（例如 `D:\plugins\dsh-deltachat`）。
2. 打开 DSH Web 界面 → **Plugins** → **Add plugin** → 选中该文件夹。
   - 机器上没有任何网络也能完成：`package.json` 已声明**零依赖**，插件管理器不会去下载任何东西；它直接用文件夹里自带的 `node_modules/`。
3. 安装完成后：Plugins 里出现 `dsh-deltachat`，**Settings** 里出现 **Delta Chat**。

> ⚠️ **不要删除或移动包内的 `node_modules/` 文件夹**——那就是原生核心和依赖本体。整个文件夹要一起拷贝。

### 如果 Add plugin 不可用（完全封闭环境）

手动安装：

1. 把 `dsh-deltachat/` 复制到 `%DSH_HOME%\profiles\<profile>\node_modules\dsh-deltachat`
2. 在该 profile 的 `cordis.patch.yml` 末尾追加：

```yaml
- id: deltachat-bot
  name: dsh-deltachat

- id: deltachat-bot-tools
  name: dsh-deltachat/tools
```

3. 重启 DSH。

---

## 离线能用什么 / What works offline

| 功能 | 离线可用 |
|---|---|
| 文字消息收发、命令（`/help` `/status` `/stop` …） | ✅ |
| 图片收发（模型看图） | ✅ |
| 文件收发 | ✅ |
| 图形设置页（启停、二维码、白名单、中继、删除重建） | ✅ |
| 语音转写 | ⚠️ 需要联网下载一次 SenseVoice 模型 |

**关于语音**：`ffmpeg` 与核心都已内置可用的方式，但 **SenseVoice 模型首次使用需联网下载**（约 1–10 分钟）。纯内网环境下：

- 若目标机器以前用过 DSH 语音输入且模型已缓存 → 可直接用；
- 否则请把模型缓存目录一起拷过去，或把 `transcriber` 设为 `off`（语音仍会作为音频附件送达，只是没有文字转写）。

**关于中继**：机器人需要一个可访问的 chatmail 中继。纯内网（无外网）环境连不上公共中继，此时需要在设置页填入**内网可访问的自建 chatmail 中继**，或改用「手动配置账号」模式连内网邮件服务器（可自定义 IMAP/SMTP）。

---

## 首次启动 / First start

1. **设置 → Delta Chat** → 选择账号方式（中继创建 / 手动配置）。
2. 状态卡出现**邀请二维码**，用手机 Delta Chat 扫码。
3. 手机发一条消息，然后在设置页「等待授权」点**允许**（白名单按 OpenPGP 密钥指纹）。

---

## 校验 / Verify

```sh
# 核心二进制是否存在（应输出文件路径）
node -e "console.log(require('@deltachat/stdio-rpc-server').getRPCServerPath())"
```

在包目录下执行；能打印出 `deltachat-rpc-server(.exe)` 的路径即为正常。

MIT License。Delta Chat 核心包为 MPL-2.0。
