# Purple Whale · 紫鲸

[中文](README.md) · English

> **Purple Whale** (Chinese: **紫鲸**) — the bridge plugin that connects DeepSeek Harness to Delta Chat, package name `dsh-deltachat`. Repository: <https://cnb.cool/linshi-2026/DSH-DC-Bridge>

Use [Delta Chat](https://delta.chat) to reach sessions in [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) from your phone. Within DSH, the plugin runs a Delta Chat bot: it creates its own chatmail address (end-to-end encrypted; no phone number or sign-up needed) and keeps that address on several relays at once so it stays reachable when a relay goes down; each Delta Chat chat corresponds to a DSH session. Message it just as you would in the Web UI; answers, files and images come back to you as messages.

> This repository is a fork of [`@soffits/dsh-deltachat-bot`](https://github.com/soffits/dsh-deltachat-bot) `v0.2.0` (MIT), named **紫鲸** (English: **Purple Whale**). The upstream runtime and all features are preserved and extensively extended: **several chats share one session** (and can switch while a turn is running); the **webxdc mini-app v2.x** — model / reasoning effort / access mode / context-usage icon chips, session and workspace pickers, a new-session wizard (choose a workspace + an Agent mode), **session pin / rename / archive / delete**, **sending images, voice and files** (base64 upload action; large files are chunked), voice bubbles, a **context switch** (leave out everything / include everything / only the latest turn), a simplified top bar with a mode badge, DSH's own icons, and the Purple Whale icon — plus the commands, state structures and tests behind these features. See [CHANGELOG.md](CHANGELOG.md) for the complete changes in each release.

## Installation

Requires DeepSeek Harness `0.4.0-0` through `0.4.x` — the whole 0.4 line, prereleases and later patch releases included (verified on `0.4.0-rc.1` in this release; `0.3.x` from `0.3.0-rc.1` also works) and Node.js 22 or newer. The Delta Chat core is a **self-hosted prebuilt** `2.74.0-unencrypted.1` (the `restore-unencrypted` branch of [`linshi-2026/deltachat-core-rust`](https://cnb.cool/linshi-2026/deltachat-core-rust), which restores unencrypted chats), vendored under `vendor/deltachat-core/`, so nothing is compiled; each `-offline-*.zip` already contains its platform's core. The JSON-RPC client is npm's `@deltachat/jsonrpc-client@2.73.0`.

**Option 1: install from a directory (after extracting the shared archive)**

1. Put the `dsh-deltachat/` folder anywhere (for example `~/plugins/dsh-deltachat`);
2. In the DSH Web UI, open **Plugins**, click **Add plugin**, and choose that folder;
3. When installation finishes, `dsh-deltachat` appears on the Plugins page and a **Delta Chat** section appears in **Settings**.

The command-line equivalent:

```sh
dsh plugin --profile "$DSH_PROFILE" add /absolute/path/to/dsh-deltachat
```

**Option 2: install from a tarball**

```sh
dsh plugin --profile "$DSH_PROFILE" add ./dsh-deltachat-1.11.23.tgz
```

The dependencies installed during setup (`@deltachat/*`, `@deepseek-ai/schemastery`) are installed automatically by DSH's plugin manager; no manual `npm install` is needed.

> Linux note: local SenseVoice speech transcription requires `ffmpeg` on the system (`apt install ffmpeg`); make sure `ffmpegPath` points at it in the plugin configuration.

This bundle inserts two plugin rows: `deltachat-bot` (the bot itself) and `deltachat-bot-tools` (registers the `deltachat_send` tool for agents).

## First start

On first run, the blank home page shows a **setup guide** that asks you to choose how the account is provided: **create on a relay** (default `cm.project26.cc`; creates a fresh chatmail address automatically) or **configure an existing account manually** (enter the mail address and password, saved in DSH credentials). Until you choose, the bot stays in `needs-setup` and creates no account; you can also click "Decide later" and choose later in Settings → Delta Chat.

Once chosen, the bot creates a Delta Chat profile on the relays listed in `relays` (default [cm.project26.cc](https://chatmail.at/relays)); this takes a few seconds. It then produces a QR code and an invite link:

```sh
dsh-deltachat invite          # prints the invite link; the QR code is $DSH_HOME/deltachat/invite.svg
```

Open this link on a phone with Delta Chat installed, or scan the QR code from the app's "New chat" screen. The phone and the bot exchange keys, and the chat appears.

## Graphical settings

The **Settings → Delta Chat** section (including the setup guide) provides:

- **Interface language**: choose "Follow DeepSeek Harness" (default), Simplified Chinese, or English. When DeepSeek Harness is in Chinese or English, the plugin follows it directly; other languages, or an unrecognized language, fall back to Chinese;
- **Status card**: running state, address, relays, connectivity, allowed/pending/chat counts, the invite link (one-click copy), and the **invite QR code** (scannable directly from the phone), with **Start / Stop** buttons (for `enabled`; start or stop the bot immediately) and a refresh button. The **Edit** (`修改`) button on the right of the relay row opens a dialog where you can add or remove Delta Chat relays (transports) actually used by the current account; the last relay cannot be deleted (the button is disabled and the server rejects the attempt too), so the bot cannot lose its connection;
- **Account mode**: create on a relay or configure manually; in manual mode, fill in the mail address and password (stored as DSH credentials, not in the config file), and optionally fill in custom **IMAP/SMTP servers, ports and encryption** (leave blank for the core's domain autoconfiguration; after changing them, deleting and recreating the account is recommended so they take effect);
- **Relay list**: one domain per line, default `cm.project26.cc`; this is the configuration list used for new accounts / later applies. Deleting one row here alone does not remove a transport that already exists in the current profile — to actually add or remove relays in use, use the **Edit** dialog on the status card;
- **Local message retention**: a day-count input (default 2 days, 0 = forever) controlling when messages are deleted from this machine;
- **Storage usage and one-click cleanup**: shows the total size of the plugin's data directory (`~/.dsh/deltachat`) split into categories (message database, database journal, attachments, old backups, state & config, command queue, other). **Clean up** deletes older visible messages through the core (counts are configurable; defaults: newest 50 messages per chat plus the current `.xdc` instance), drops hidden mini-app snapshot mails and old instances, keeps the newest few snapshots of each live instance (default 3), removes trash leftovers and pre-upgrade backups, then checkpoints and vacuums the database. The account, allowlist, chat bindings, state and current mini-app instance stay; the bot restarts briefly. **Daily automatic cleanup** is on by default: at startup and once a day it checks whether storage is over 5 MB and 24 hours have passed since the last cleanup, then runs the same cleanup; the retention counts can be changed in the card. Data comes from `/dsh-deltachat/storage` (GET measures; POST cleans up and must be same-origin);
- **Allowed contacts**: add/remove allowlist entries (fingerprint + name), and list contacts **waiting for approval** with a one-click **Allow**;
- **Danger zone**: **Delete account and recreate** with a two-step confirmation — deletes the local account and creates it anew; the address and key change, chat bindings are cleared, the allowlist is kept, and phones must scan a new invite.

The same "delete and recreate" operation is also available from the command line: `dsh-deltachat reset`. Status data goes through the plugin's own local route (`/dsh-deltachat/status`, reachable from loopback addresses only), and configuration writes go through DSH's standard settings channel; changes take effect immediately.

## Configuration

| Field | Default | Description |
|---|---|---|
| `enabled` | `true` | Whether the bot is enabled |
| `accountMode` | `relay` | Account method: `relay` (create on a relay) or `manual` (configure an existing account manually) |
| `setupDone` | `false` | Whether the first-run account-method choice has been completed; while `false`, the bot waits for setup and creates no account |
| `language` | `auto` | UI language of the plugin settings page: `auto` follows DeepSeek Harness, `zh` is Simplified Chinese, `en` is English; defaults to `auto`, and falls back to Chinese when the language cannot be determined or is unsupported |
| `imapServer` / `imapPort` / `imapSecurity` | `''` / `0` / `automatic` | Custom IMAP server, port and encryption for a manual account (`automatic`/`ssl`/`starttls`/`plain`); leave blank to let the core autoconfigure from the domain |
| `smtpServer` / `smtpPort` / `smtpSecurity` | `''` / `0` / `automatic` | Custom SMTP server, port and encryption for a manual account; leave blank to let the core autoconfigure from the domain |
| `deleteDeviceAfterDays` | `2` | Local message retention in days (the core's `delete_device_after`): messages are deleted from this machine after N days, `0` keeps them forever; applies to already stored messages too once set |
| `autoCleanup` | `true` | Automatic cleanup: checked at startup and once a day; runs the same cleanup when storage is over 5 MB and 24 hours have passed since the last cleanup |
| `cleanupKeepMessages` | `50` | Visible messages kept per chat by each cleanup |
| `cleanupKeepUpdates` | `3` | Mini-app snapshots kept per live instance by each cleanup |
| `displayName` | `DSH` | Name shown in Delta Chat |
| `avatar` | | Absolute path of an image to use as the bot avatar |
| `relays` | `[cm.project26.cc]` | Chatmail relays, given by domain. A relay added here joins the profile; a relay removed here stays in the profile |
| `allowedUsers` | `[]` | Entries shaped like `{ fingerprint, name }` |
| `peopleFile` | | JSON file containing a `deltachat_keys` object that maps fingerprints to names, for session titles |
| `cwd` | DSH's directory | Directory where new sessions start |
| `agentPreset` | | Preset used by new sessions; leave blank to use the default |
| `mirrorTurns` | `true` | Whether to show turns started elsewhere |
| `showCost` | `true` | Append the turn's usage and cost to the end of the answer (requires `@local/dsh-token-cost`) |
| `busyMessages` | `steer` | `steer` or `queue` |
| `transcriber` | `dsh` | `dsh`, `command` or `off` |
| `transcribeLanguage` | | Language hint for DSH speech transcription |
| `transcribeCommand` | `[]` | Program and arguments; `{file}` is the recording file |
| `ffmpegPath` | `ffmpeg` | Decodes audio for DSH speech transcription; an absolute path to `ffmpeg.exe` is recommended (the default PATH also works after installing and restarting DSH) |

All fields apply live; no change needs a DSH restart. Relays, name and avatar take effect immediately.

Pick relays you expect to be online in the long term; the [chatmail relay list](https://chatmail.at/relays) has many. Relays delete accounts after about 90 days without a login, which a continuously running bot never lets happen.

## Screenshots

> The screenshots use fictional demo accounts and chat content; they contain no real user data.

<p align="center">
  <img src="docs/screenshots/mini-app-chat-en.png" width="300" alt="Purple Whale mini-app chat interface (demo data)" />
  <img src="docs/screenshots/mini-app-stats-en.png" width="300" alt="Purple Whale mini-app session statistics (demo data)" />
  <img src="docs/screenshots/mini-app-settings-en.png" width="300" alt="Purple Whale mini-app language and theme settings (demo data)" />
</p>

## Who may talk to it

By default nobody can, unless you allow them. Only keys listed in `allowedUsers` get replies from the bot; everyone else is ignored and receives nothing. A person is identified by their **key fingerprint**, not their address, because the address changes when they add or switch relays.

To allow yourself, message the bot first, then ask which contacts it ignored:

```sh
dsh-deltachat status          # "pending" lists ignored contacts with their fingerprints
dsh-deltachat allow "3C1F 9E0A 5B7D 2468 ACE0 1357 9BDF 0246 8ACE 1357" --name Alex
```

`allow` writes through DSH's configuration editor, with the same effect as editing the settings page by hand. You can also write it directly into the profile:

```yaml
- id: deltachat-bot
  config:
    allowedUsers:
      - fingerprint: 3C1F9E0A5B7D2468ACE013579BDF02468ACE1357
        name: Alex
```

Your own fingerprint is the part after `#` in your own Delta Chat account's invite link. If you want the bot to start the chat, hand it your invite link once your key is allowed:

```sh
dsh-deltachat join "https://i.delta.chat/#3C1F9E0A...&a=you%40relay.example&n=Alex"
```

Every message the agent receives starts with a line the bot builds from the verified key, for example `[Alex 的消息(10, 42)]`: the name comes from the allowlist, and the parentheses hold the chat id and the message id (replies, quotes and `deltachat_send` all address messages by them). The fingerprint no longer appears on this line — it is used only for authorization and identity, and `/id` shows it when needed. No text in the message body can forge this line.

## Chats and sessions

- The first message in a chat creates a new session under `cwd`. Every group you create with the bot gets its own session, like a separate topic.
- A session can be shared by several chats (for example, one chat with the bot on the phone and another on the computer): selecting it with `/sessions` in another chat just adds that chat, without taking the session away from the original chat. Answers are sent to every chat bound to it; questions and tool approvals are also asked in each chat separately, and whichever replies first counts as the answer.
- Session titles use the format `DeltaChat-<person>-<task>`: `person` is the chat's counterpart (the group name for a group chat), and `task` is the conversation title DSH generates, or the chat name until that title exists. The name comes first from `peopleFile`, then from `allowedUsers`, and finally from the other party's Delta Chat profile.
- Delta Chat has no typing indicator, so the bot adds a ⏳ reaction as soon as it takes your message and removes it once the answer is sent (it also cleans up on a failed or stopped turn, and after a restart).
- If a message arrives while a turn is already running, it joins that turn (as in the Web UI, with `busyMessages: steer`) and shows 👀 until that turn ends. With `busyMessages: queue`, it waits for the current turn to end, keeping ⏳ until its own turn is answered.
- Turns started elsewhere (scheduled tasks, the Web UI) also appear in the chat unless `mirrorTurns` is disabled.
- With the `@local/dsh-token-cost` plugin installed, the answer ends with a line giving this turn's usage and estimated cost, such as `用量 12.3k tok · 本轮消费 ≈ ¥0.0021`; the values come from that plugin's `tokenCost` session projection (the same source as the small pill beside the composer in the Web UI). Without the plugin, or with `showCost` set to `false`, no such line is appended. The mini-app shows the same numbers compactly in the answer action row as `12.3k · ¥0.0021` (without `tok`, `本轮` or `≈`).
- When the turn ends, the answer is returned as plain text: Delta Chat chat text does not render Markdown, so the bot converts it to readable text (the mini-app's reply bubbles do render Markdown). Files the agent delivers, and local images inline in the answer, are sent as files. If the answer is exactly `[SILENT]`, nothing is sent.
- Images you send are passed to the model as images; other files as attachments. Voice messages are transcribed to text by DSH's speech transcription service (or by a command you specify; see `transcriber`), with the original audio attached as well. The `dsh` mode needs `ffmpegPath` to point at **ffmpeg** (an absolute path is safest), and the **first transcription downloads the local SenseVoice model** (about 1–10 minutes, during which the message shows ⏳). Transcription failures do not lose the message either: the reason and the audio are attached.
- When the agent starts helpers (subagents) during a turn, a status message in the chat lists their models and running times and is edited in place as they start and finish; `/agents` lists the session's helpers and their latest reports on demand.
- Quoting a message tells the agent what you are replying to. Adding a reaction to a bot message is stored in the session but does not trigger a turn.
- When the agent asks a question, the options are shown as a numbered list; the mini-app (v2.39+) renders them as directly tappable buttons (one tap answers a single-choice question; multi-select questions are ticked and confirmed with "Confirm selection"). You can still answer with a number, an option's text, or your own words in the chat or the mini-app (a mini-app reply answers a pending question first, and typed slash commands such as `/allow` and `/deny` run too). Pending tool approvals also get Allow / Deny buttons in the mini-app and still wait for `/allow` or `/deny`.

## Phone mini-app (webxdc)

Send `/app` in a chat (or `dsh-deltachat send --chat <id> --file dsh-deltachat.xdc` from the command line), and the bot posts the bundled **`dsh-deltachat.xdc`** mini-app into that chat; tap **Start** on the message to open a phone-app-like interface that drives **the same sessions** as the text chat:

- **Chat view**: bubble-style sending and receiving, with optimistic sends (shown locally with ⏳ first, resent automatically with the same id after 6 seconds without an acknowledgment, then marked red and tappable to resend if still unacknowledged); long assistant bubbles share one maximum width while short replies stay content-sized; every answer's action row shows compact **usage** (`12.3k · ¥0.0021`, from the `tokenCost` projection) and a Fullscreen button that opens a reading view showing only that answer, with the mini-app's top bar and composer hidden and a floating Exit button at the bottom-right; the top bar shows the session title + a connection-status dot and the version number; a pending tool approval or question is shown above the input box; when a message or decoded image changes the height, only a reader already at the bottom keeps following, and scrolling up to read is never pulled back;
- **Startup progress**: the `#boot` overlay is static HTML, so it paints while the script is still parsing instead of leaving a blank screen. An error thrown while handling an update ends the wait: the boot screen shows `Mini-app error: …` with a Retry button (`window.onerror`/`unhandledrejection` are wired in too) instead of spinning forever, and the status sheet gained a Mini-app instance row with the current instance message id and the latest switch (new message / an older instance is still posting / message deleted) plus its time. It walks through “waiting for the Delta Chat bridge → connecting to the bot → requesting the session state → state received, rendering” with the elapsed time, then shows the received bytes, speed and total time when the first snapshot lands (for example `Received 84 KB · 21 KB/s · 4.0 s`) and fades out. A percentage is shown only against the **previous** launch's real duration and state size, as `about 63%` (clamped to 4–96% and reaching 100% only when the snapshot arrives); without a baseline the bar stays indeterminate rather than inventing progress. With local cache the cached content renders first and the overlay closes at once; if the client never injects the webxdc bridge, it closes after 20 seconds so the top bar can show the real error;
- **Avatars and Markdown**: the first bubble of each speaker's consecutive group has a circular avatar — Purple Whale uses the built-in icon, and in a 1:1 chat the user's avatar is their Delta Chat profile picture (the snapshot's `user.avatar`), with the first character of the name shown when no picture is set. The avatar is half embedded in a semicircular notch at the top edge of the bubble and half outside, with a 4px gap and R6 fillets at the notch corners. Messages render common Markdown: headings, bold / italic / strikethrough, inline and fenced code, links, quotes, lists / task items, horizontal rules, and tables. Local images referenced by assistant Markdown (`![alt](absolute path)`) are rendered inside the bubble; tap an image to load and view its original size on demand.
- **Composer card**: Model, Reasoning effort, Access mode and the context switch are grouped in the bottom row of the composer card (tapping opens the same bottom-sheet pickers, using the same logic as `/model` / `/effort` / `/mode`); on the left are `+` and images, and the microphone is at the far right, to the left of the send button. Below the card at the far right is a context button showing just a ring and a percentage; tapping it shows the "Context used" percentage, `~used / window`, a three-segment usage bar, and the token counts for "System prompt / Tool definitions / Conversation messages". The database icon next to it is cumulative token usage, shown compactly on the button as `846M tok · 98%` (without cache-hit text); tapping it shows the exact total, cache hits, uncached input, cache reads and output. If token-cost is installed, only the amount is shown beside it (for example `¥44.041`, without "total cost" or an approximation sign). The send button turns into a stop square while a turn is running and the input is empty, and returns to send once text is entered; the placeholder shows "Insert into this turn" or "Queue" depending on `busyMessages`.
- **Session statistics**: below the composer card and before the Token usage button is a compact stats button. Collapsed, it shows only a **gauge icon and the output speed** (for example `88 tok/s`) — no label or turn count, to save space. Tapping it opens **Session statistics** with "141 turns 2924 steps", LLM time, Tool time, average time to first token (TTFT), and Tokens per second (TPS). These numbers use the same definitions and formatting as DSH's own session statistics and come from the `sessionStats` projection.
- **Live channel and live thinking (thinking is optional and experimental)**: in one-to-one chats the mini-app (v2.38+) connects to the webxdc realtime channel (`joinRealtimeChannel()`) automatically and completes the `hello`/`ready` handshake. Once connected, in-turn progress state (assistant steps, tools, plans, todos, stats, ...) travels as **ephemeral snapshot frames** over realtime: they update the current page only and are not written to status updates, snapshots or the cache. Key events (turn start/end, user messages, session title, delivered files, system messages), commands and answers still use the stored update channel. Without a live connection, progress falls back to the stored channel with a longer coalescing interval (one snapshot every 20 seconds by default). The device-local **Live thinking (P2P, experimental)** switch in Settings is off by default and only controls whether thinking text is shown: when enabled, a `Live · P2P` badge appears beside "Thinking…" and DSH's `agent/assistant-stream` reasoning deltas appear in a collapsible panel (collapsed by default). Deltas are coalesced for about 120 ms, carry an `attemptId` and a per-attempt sequence number, and a gap stops that partial view. Successive DSH steps append to the same panel with a blank line, and an abandoned retry removes only its own segment. A missing API, failed handshake, missed heartbeat, backgrounded page, switched session or finished turn falls back to the update snapshots. **Thinking text is transient page memory only** and is never written to `state.json`, a snapshot or the chat; the switch lives in this device's mini-app `localStorage` and is not synced.
- **Sending images / voice / files**: the paperclip button picks images (you can select several at once; they are attached in selection order; images over the webxdc update size limit are automatically downscaled and converted to JPEG); tap the microphone button once to start recording and again to send (or tap ✕ to cancel). After choosing, the composer card first shows a thumbnail, the voice duration and a sending status; you can remove it, then tap send. Images enter the session as image attachments, and voice goes through the same transcription flow as chat voice messages with the original audio attached; text in the input box becomes the caption of that send. When several attachments are staged, each `upload` carries the batch id and the original index; the bot waits for every part and then submits one ordered prompt with the caption (pictures are labeled `Picture 1/N` and files `File 1/N`). A missing part never results in a partial prompt, and the bot asks you to resend after a timeout; a single attachment keeps the original one-action path. After Send, attachments immediately appear as local message bubbles (images show their preview), with sending progress at the lower right; failures show an error and a retry action, and the real snapshot replaces the local bubble when it arrives. The internal `[Picture … from the DSH mini-app]` placeholder is not shown. Uploaded data is packed into a webxdc `upload` action as base64, deduplicated/acknowledged by action id. **+ → Send file** chooses any files (several at once, and they can share a batch with images or voice). A file within the single-update limit is uploaded as a normal `kind: 'file'` action; a larger file is split at 4-character boundaries into at most 64 chunks sharing one action id. `upload-chunks` reassembles the complete file before it enters the same batch/submission flow; a missing chunk times out with a resend notice and never gives the agent a partial file. Each chunk still obeys the webxdc `sendUpdateMaxSize`; the per-file cap is roughly that value × 64 × 3/4, as reported by the phone.
- **Answer actions / todos / timeline**: every answer has its own row to copy the Markdown source, tap Fullscreen (now in the old retry slot, right after Copy), and see compact usage when a cost projection exists. Fullscreen shows only that answer and scrolls; the mini-app's top bar and composer are hidden, with a floating Exit button at the bottom-right. Above the composer, the adaptive bar shows the active DSH Timeline task tree and its progress when one exists, otherwise DSH's collapsible todo bar (expands automatically the first time, shows progress and the current item). The top-right `…` → Timeline switches automatically too: with a DSH task tree it shows the tree, task status and progress, timed reports and discussions. Open a task to request pause/resume, set P0–P3 priority or add a comment (which is also sent to the agent as a message); you can also remove a task tree after confirmation. Without a task tree it still shows to-dos and the session's turn outline. DSH's experimental Timeline plugin is detected automatically after it is enabled; no extra mini-app switch is needed.
- **Voice bubbles**: voice messages (sent in the chat or recorded in the mini-app) appear as bubbles: a microphone badge, "Voice message" + duration, a transcription chip, the transcript as the body, and a small note below saying who transcribed it / that no speech was recognized / that it was not transcribed; the raw `[Delta Chat voice message …]` prompt header is no longer shown.
- **Recording on PC**: the Delta Chat desktop app currently does not grant webxdc microphone permission (it rejects outright, with no system prompt). The mini-app shows a "Cannot record" explanation and offers "Choose an audio file…" as a fallback (choose an audio/* file to send as a voice upload, for short recordings within the single-update size limit); on phones the system prompts for permission and recording works as usual.
- **Left sidebar** (top-left): a DSH-style session drawer — lists sessions grouped by workspace, with the current session marked ✅ and one also used by another chat marked 🔗 (selecting it only joins the sharing and does not take the session away from the other chat); tap a row to make this chat use that session; the first row of each group is "New session"; at the bottom of the sidebar are "Plugins" and "Settings";
- **Plugins / Settings**: when the host provides `pluginManager`, the Plugins page can be opened from the left sidebar to browse installed plugins and the official catalog, enable/disable bundles, and install plugins offered by the catalog (no arbitrary local paths; dsh-deltachat itself cannot be disabled); otherwise the Plugins entry is not shown. The Settings page includes **Interface language** and **Theme**: the language can be "Follow Delta Chat" (default; reads the webxdc's `navigator.language`, falling back to Chinese when it cannot tell), Simplified Chinese, or English; themes are **Light / Eye-friendly beige / Dark**. Choices apply immediately and are remembered per chat;
- **New-session wizard**: the "New session" menu item or "New session" in the session list opens a sheet — first pick a **workspace**, then a **mode** (Agent preset: Standard / Chat / PTC / Minimal / Creator mode, etc.); after "Start new session", the next message creates a session in the chosen workspace under the chosen mode. "Add workspace…" below the workspace list registers an existing absolute directory path on the computer into DSH's workspace list (the directory is not created automatically);
- **Session actions**: at the end of each session row is ⋯ — Pin / Unpin, Rename, Archive / Unarchive, Delete (with confirmation). Pinned sessions come first (with a pin icon); archived ones are in the "Archived" collapsible section at the bottom of the list, where they can be unarchived; deleting also removes the session's DSH session files (a running session cannot be deleted). Switching sessions shows a "Loading session…" progress bar at the top until the new session's snapshot arrives (a refusal ack or timeout also ends it); the input and send-related controls are disabled while it is showing, and a row sends a stable session id rather than its position. Opening the list requests a fresh snapshot immediately; archiving/unarchiving on the desktop, and session added/removed events, also trigger a refresh. Choosing a stale row whose session was archived or deleted shows a notice and refreshes the list — it never resolves the old row number against a different current list.
- **Context switch** (Chat mode): the `context-injection` icon in the bottom row of the composer card. Tap it to "Turn off context"; afterwards the model sees none of the earlier conversation (only the current message each time); tap again and choose from "Include none / Include all / Only the latest turn" to restore context.
- **+ menu and top-right menu**: `+` opens "Add & commands" — Send image, Send file, Record voice, Goal, Plan mode, Sessions, Model, Reasoning effort, Access mode, Context switch, Compact context (confirm first, then `/compact`; unavailable while a turn is running), Status, Message display, All commands, About; "Goal" lets you view/edit/pause/resume/clear the current goal. The top-right `…` has Chat / Timeline / Status / Message display / About.
- **Message display**: saved per chat in `state.json` under `webxdcPrefs` as three independent locations: **Answer display** (default: both), **Notification display** (default: chat only), and **File display** (default: chat only), each with "Show in both / Show in mini-app only / Show in chat only". A separate "Show process feedback" switch (default on) controls ⏳/👀 reactions and helper progress; live thinking keeps its own experimental switch. Direct command/button feedback returns only to where it was triggered. Full question and approval text, session/goal/upload/mirror notices, and agent-initiated text follow Notification display. Files over 5 MB always go to the chat and get a non-downloadable hint in the mini-app. A message sent from the Web UI / Telegram appears in the mini-app only as its original user bubble; the duplicate "from Web / Telegram" notice is no longer posted there, while the chat-side notice remains.
- **File cards**: files sent by the bot follow File display in the chat, the mini-app or both. A mini-app card up to 5 MB offers "Download" (retrieved on demand in webxdc update chunks, checked by size and SHA-256) and "Forward…" (when the client provides `window.webxdc.sendToChat`; the user chooses the destination chat and confirms, never a silent forward). Cards over 5 MB only carry the hint; the actual file is in the chat. File display affects only files created afterwards; the `/app` `.xdc` and `/fork` group intro are command side effects and are not affected by File display. File cards are merged with messages and notices by their timestamps, so old images no longer stay pinned below the newest answer.
- **Received images**: images in the session are shown inside bubbles as compressed thumbnails; tap to load and view the original rather than only the 320px thumbnail. Image files from the bot are auto-downloaded and displayed as images (Download / Forward remain available), so no first tap on Download is needed. Up to the latest 4 are kept within the overall character budget, and beyond that only the count is recorded.

Reliable communication goes over the webxdc **update channel**: every state/action message between the mini-app and the bot is an ordinary **end-to-end encrypted** Delta Chat message in this chat, with no extra network permission (the webxdc sandbox forbids apps from accessing the network directly). The bot pushes numbered **full state snapshots** (sessions, recent messages, status), and the mini-app discards out-of-order packets by sequence number; actions carry a unique id, and the bot deduplicates by id and acknowledges them in the snapshot (`acked`), so resending is safe. To avoid flooding, stored snapshots are pushed only for **key events** (turn start/end, user messages, session title, delivered files, system messages) or bot output (1 second after quiet, at most one every 4 seconds); bulk progress during a turn uses the realtime lane, falling back to at most one stored snapshot every 20 seconds when no live peer is connected. A single stored snapshot holds at most 90 KB and 40 messages, dropping the oldest when over. The **realtime lane** carries ephemeral progress snapshot frames and optional live thinking; neither is stored or replayed, and key state, commands and final answers still come from the update channel. It uses Delta Chat's Iroh-based P2P networking; when hole punching fails, Iroh can relay already-encrypted traffic, and the webxdc API does not expose which path was used.

After changing `webxdc/index.html`, `webxdc/realtime.js`, `webxdc/markdown.js` or `manifest.toml`, repack with `webxdc/build.ps1` (entries must be exactly the flat names `index.html`, `realtime.js`, `markdown.js`, `manifest.toml`, `icon.png`).

### Commands

Send these commands as messages; Delta Chat apps make them tappable.

| Command | Result |
|---|---|
| `/help` | List commands |
| `/new` | Start a new session here; the old session stays in DSH (a running turn is not stopped) |
| `/stop` | Stop the running turn; switching sessions does not need it |
| `/clear` | Drop any messages still waiting in the session queue |
| `/status` | Bot, relay and session status |
| `/current` | Show this chat's session |
| `/last [1-5]` | Show the latest answers |
| `/agents` | List the session's helpers and their latest reports |
| `/sessions` | List workspaces; `/sessions 2` displays workspace 2's sessions; `/sessions 2 3` brings session 3 into this chat (`0` opens a new session). You can switch while a turn is running: the old session keeps running in the background, and its answer stays there and is not sent to this chat |
| `/workspace <n>` | Open a new session in workspace n |
| `/fork [name]` | Make a new group with the same members and fork the session there |
| `/rename <name>` | In a group chat, change the group's name; in a one-to-one chat, change the session title |
| `/goal …` | Goal actions: `/goal <objective>`, `/goal edit <objective>`, `pause`, `resume`, `clear` |
| `/menu` | View the model, reasoning effort, access mode and context together |
| `/model` | List providers; `/model 2` lists that provider's models; `/model 2 5` picks one |
| `/effort`, `/mode` | Choose reasoning effort and access mode the same way |
| `/context` | Context usage for the session |
| `/allow`, `/deny` | Answer a tool approval that is waiting |
| `/invite` | Show the bot's invite link |
| `/id` | Show your key, the bot's key and the chat id |
| `/ping` | Check whether the bot responds |
| `/restart` | Reconnect to Delta Chat |
| `/app` | Send the mini-app (webxdc) into this chat |
| `reset` (CLI) | `dsh-deltachat reset`: delete the local account and recreate it |

A message that starts with `/` but **does not match** any of the commands above (for example a path `/home/...`) enters the session as ordinary text.

## Sending from scripts, agents and other plugins

Other plugins send through the `deltachatChats` Host service:

```js
await ctx.get('deltachatChats').send({
  to: 10,                       // chat id (/id in the chat shows it)
  text: 'Build finished',       // Markdown; converted to plain text
  files: ['/abs/path/log.txt'],
  from: { job: 'nightly build' }, // or { sessionId } or { label }
  replyTo: 42,                  // optional: quote a message
})
```

Errors that a retry cannot fix carry `retryable: false`. The message is also recorded in the session bound to that chat (without starting a turn), so the agent knows it was sent; if the other party later quotes it, the agent can tell which job or session sent it. `chats()` lists chats bound to sessions, and `invite()` returns the invite link.

Agents can use the `deltachat_send` tool, which offers the same options (plus `reaction` to add a reaction to a message). A session's own answers already go to its chats, so the tool **refuses** to send plain text from the session to a chat it is bound to, avoiding duplicate answers; text accompanying a file send is not repeated in the answer either. From the command line:

```sh
dsh-deltachat send --chat 10 --job backup "Backup done"
dsh-deltachat send --chat 10 --file /tmp/report.pdf
dsh-deltachat react --chat 10 --reply-to 42 👍
dsh-deltachat chats
```

The command line talks to the running bot through a spool directory under `$DSH_HOME/deltachat`, so it needs no network access to DSH. A message sent while DSH is stopped queues there and is delivered when the bot starts.

## Where files live

Everything is stored under `$DSH_HOME/deltachat/`:

- `accounts/`: the Delta Chat profile, including the bot's private key and message database. Do not put it in shared backups you do not control; also keep it when migrating DSH, or the bot gets a new address and key and others have to scan the QR code again.
- `state.json`: chat-to-session bindings, ignored contacts, and the log of messages sent by jobs and sessions.
- `status.json`: the bot's state and latest error, for diagnostics.
- `invite.txt`, `invite.svg`: the invite link and its QR code.
- `spool/`: requests from the command line.

The bot's log lines appear in DSH output prefixed with `[dsh-deltachat-bot]`.

## Updates and removal

Update it like any DSH plugin. Every release pins the Delta Chat core to a tested version.

To remove it, first remove this bundle from DSH, then delete `$DSH_HOME/deltachat/` (unless you want to keep the bot's identity). People who have chatted with it can delete the chat in their own app.

## Troubleshooting

- **The bot does not reply.** `dsh-deltachat status` shows whether it is running and lists ignored contacts; the most common cause is a missing entry in `allowedUsers`. DSH's log has lines prefixed `[dsh-deltachat-bot]`.
- **"no relay could create the Delta Chat profile".** None of the relays in `relays` could be reached or would accept a new account. Try a different relay from the [relay list](https://chatmail.at/relays).
- **Core stopped.** The bot restarts it with a growing delay (5 seconds up to 5 minutes) and logs the reason it stopped.

## Development

```sh
npm install
npm test          # unit and bridge tests with a fake core and a fake Host
npm run e2e       # real relays: a bot and two throwaway accounts, all deleted afterwards
```

Every `npm run e2e` run creates fresh accounts on public relays; run it only when message handling or the core changes, not repeatedly. Set `E2E_BOT_RELAYS` and `E2E_TESTER_RELAY` to choose other relays.

### Release pipeline (CNB)

Pushing a `v<version>` tag automatically runs the `tag_push` pipeline in [.cnb.yml](.cnb.yml): check that the tag matches `package.json`'s `version` (`v1.2.1` ↔ `1.2.1`) → run all tests → `node scripts/build-xdc.mjs` builds the webxdc mini-app → package the Windows x64 / Linux x64 offline bundles separately → `git:release` creates the Release → `cnbcool/attachments` attaches the artifacts as Release assets → `tencentcom/git-sync` syncs `main` and the tag to <https://github.com/imysl0/DSH-DC-Bridge> (credentials `GIT_USERNAME` / `GIT_ACCESS_TOKEN` from `linshi-2026/env`). Once GitHub receives the tag, [.github/workflows/release.yml](.github/workflows/release.yml) packages once more with the same script on `ubuntu-latest` and publishes a same-named GitHub Release with `gh release`.

```sh
git tag v1.2.1
git push origin v1.2.1
```

| Release asset | Description |
|---|---|
| `dsh-deltachat-<version>-offline-win-x64.zip` | Windows x64 offline bundle with the `@deltachat/stdio-rpc-server-win32-x64` core |
| `dsh-deltachat-<version>-offline-linux-x64.zip` | Linux x64 offline bundle with the `...linux-x64` core |
| `dsh-deltachat-<version>.xdc` | the webxdc mini-app, a **platform-independent** standalone file (also included in both offline bundles) |
| `SHA256SUMS.txt` | SHA-256 checksums of the files above |

**Offline bundles must be per platform**: the Delta Chat native core in `@deltachat/stdio-rpc-server` is split into per-`os-arch` npm packages (win32-x64 / linux-x64), and the binaries in `node_modules` cannot be mixed. The plugin's JavaScript and the `.xdc` itself are platform independent. The mini-app can be downloaded separately as a `.xdc` and sent/opened without reinstalling the plugin.

## License

MIT. The Delta Chat core packages use MPL-2.0.
