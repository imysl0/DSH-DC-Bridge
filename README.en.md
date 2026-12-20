# Purple Whale (紫鲸)

> **Purple Whale** — the DeepSeek Harness × Delta Chat bridge plugin, package name `dsh-deltachat`. Repository: <https://cnb.cool/linshi-2026/DSH-DC-Bridge>

Use [Delta Chat](https://delta.chat) to reach sessions in your [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). Within DSH, the plugin runs a Delta Chat bot: it creates its own chatmail address (end-to-end encrypted; no phone number or sign-up needed), keeps that address on several relays so it stays reachable when a relay goes down, and ties each Delta Chat chat to a DSH session. Message it just as you would in the Web UI; answers, files and images come back to you as messages.

This is a fork of [`@soffits/dsh-deltachat-bot`](https://github.com/soffits/dsh-deltachat-bot) `v0.2.0` (MIT), now named **Purple Whale (紫鲸)**. Upstream runtime and features are preserved and extended substantially: **several chats share one session** (and can switch while a turn is running); the **webxdc mini-app v2.x** — model / reasoning-effort / permission / context-usage icon chips, session & workspace picker, a new-session wizard (workspace + agent preset), **session pin / rename / archive / delete**, **picture and voice upload** (base64 upload action), voice bubbles, a **context switch** (leave out / bring back everything / latest turn only), the simplified top bar with a preset badge, DSH's own icons and the Purple Whale icon — plus the commands, state and tests behind them. See `CHANGELOG.md` section `1.2.0` for the details; `README.md` is the Chinese guide.

## Installation

Requires DeepSeek Harness `0.3.0-rc.1` through `0.3.x` (verified on `0.3.0-rc.4`) and Node.js 22 or newer. A prebuilt npm binary (`@deltachat/stdio-rpc-server`) provides the Delta Chat core without compilation; the `-offline-win-x64.zip` archive bundles the Windows x64 core.

**From a directory (extract the shared archive first)**

1. Put the `dsh-deltachat/` folder anywhere, for example `~/plugins/dsh-deltachat`.
2. In the DSH Web UI open **Plugins**, click **Add plugin**, and pick that folder.
3. Once it installs, `dsh-deltachat` appears in Plugins and a **Delta Chat** section appears in **Settings**.

The shell equivalent:

```sh
dsh plugin --profile "$DSH_PROFILE" add /absolute/path/to/dsh-deltachat
```

**From a tarball**

```sh
dsh plugin --profile "$DSH_PROFILE" add ./dsh-deltachat-1.1.0.tgz
```

The plugin manager installs the dependencies (`@deltachat/*`, `@deepseek-ai/schemastery`) itself; no manual `npm install` is needed.

> Linux: local SenseVoice transcription needs `ffmpeg` on the machine (`apt install ffmpeg`); point `ffmpegPath` at it in the plugin configuration.

The bundle adds two plugin rows: `deltachat-bot` (the bot itself) and `deltachat-bot-tools` (which gives agents the `deltachat_send` tool).

## First start

On first run, a **setup step** opens over the blank home view and asks how the account should come to be: **create on a relay** (default `cm.project26.cc`, a fresh chatmail address) or **use an existing account** (mail address and password stored as DSH credentials). Until the choice is made the bot stays in `needs-setup` and creates nothing; "Decide later" defers it to Settings → Delta Chat.

Once chosen, the bot creates a Delta Chat profile on the relays named in `relays` (default [cm.project26.cc](https://chatmail.at/relays)). This takes a few seconds. It then produces a QR code plus an invite link:

```sh
dsh-deltachat invite          # prints the link; the QR code is $DSH_HOME/deltachat/invite.svg
```

Open the link on a phone that has Delta Chat installed, or scan the QR code on the app's "New chat" screen. The app and the bot exchange keys, and the chat appears.

## Who may talk to it

Nobody can, unless you allow it. Only keys listed in `allowedUsers` get replies from the bot; all others are ignored and receive nothing. People are identified by their key fingerprint, not their address, because an address changes when someone adds a relay or switches to another.

To give yourself access, message the bot once, then ask it which contacts it ignored:

```sh
dsh-deltachat status          # "pending" lists ignored contacts with their fingerprints
dsh-deltachat allow "3C1F 9E0A 5B7D 2468 ACE0 1357 9BDF 0246 8ACE 1357" --name Alex
```

`allow` stores the entry through DSH's configuration editor, exactly as the settings page would. You can also add it to the profile by hand:

```yaml
- id: deltachat-bot
  config:
    allowedUsers:
      - fingerprint: 3C1F9E0A5B7D2468ACE013579BDF02468ACE1357
        name: Alex
```

Your fingerprint is also the part after `#` in the invite link for your own Delta Chat account. If you want the bot to start the chat, supply your invite link after your key is allowed:

```sh
dsh-deltachat join "https://i.delta.chat/#3C1F9E0A...&a=you%40relay.example&n=Alex"
```

Every message the agent receives starts with a line the bot adds from the sender's verified key, such as `[Alex 的消息(10, 42)]`: the allowlist's name for that key, then the chat id and the message id a reply addresses. The fingerprint itself is not in the line — it only authorizes and identifies the sender; `/id` shows it on demand. No text in the message can change that line.

## Chats and sessions

- The first message in a chat starts a new session in `cwd`. Each group you create with the bot gets its own session, much like a separate topic.
- Several chats can share one session (say, a phone chat and a laptop chat): picking it with `/sessions` in another chat adds that chat instead of taking the session away from the first one. Answers go to every bound chat; a question or tool approval is asked in each of them and the first reply counts.
- Session titles use `DeltaChat-<person>-<task>`: the other party in the chat (a group's name, for a group) plus either the conversation title DSH produces or the chat's name until that title exists. A person's name comes from `peopleFile` when configured, else from `allowedUsers`, else from their Delta Chat profile.
- Delta Chat has no typing indicator, so the bot reacts ⏳ to your message as soon as it takes it and removes the reaction once the answer is sent (also when the turn fails or is stopped, and after a restart).
- If a message arrives while a turn is running, it joins that turn, as in the Web UI (`busyMessages: steer`), and shows 👀 until that turn ends. With `busyMessages: queue`, it waits for the turn to finish and keeps ⏳ until its own turn is answered.
- Turns started elsewhere (scheduled tasks, the Web UI) also show up in the chat unless `mirrorTurns` is off.
- With the `@local/dsh-token-cost` plugin installed, every answer ends with the turn's usage and estimated cost, such as `用量 12.3k tok · 本轮消费 ≈ ¥0.0021`. The numbers come from that plugin's `tokenCost` session projection — the same source as its pill beside the composer. Without the plugin, or with `showCost` off, no line is added.
- When the turn ends, replies arrive as plain text: Delta Chat's chat text does not render Markdown, so the bot turns it into readable text (the mini-app's bubbles do render Markdown). Files the agent presents, and local images inside an answer, are sent as files. An answer that is exactly `[SILENT]` sends nothing.
- The model receives images you send as images; other files come through as attachments. Voice messages are transcribed by DSH's speech-to-text service (or by a command you choose; see `transcriber`) and attached. The `dsh` mode needs **ffmpeg** on `ffmpegPath` (an absolute path is safest) and, on first use, **downloads the local SenseVoice model** (about 1–10 minutes; the message shows ⏳ meanwhile). Transcription failures never drop the message: it arrives with the reason and the audio attached.
- When the agent starts helpers (subagents) during a turn the chat receives, one status message lists them with their model and running time, and is edited as each one starts and finishes; `/agents` lists the session's helpers with their last reports.
- Quoting a message tells the agent what you are replying to. A reaction to the bot's message is saved in the session but does not begin a turn.
- When the agent asks a question, the options show as a numbered list: answer with a number or in your own words. A tool that needs approval waits for `/allow` or `/deny`.

## Phone mini-app (webxdc)

Send `/app` in a chat (or `dsh-deltachat send --chat <id> --file dsh-deltachat.xdc` from the shell) and the bot posts the bundled **`dsh-deltachat.xdc`** into that chat; tap **Start** on the message for a phone-app surface over **the same sessions** the text chat drives:

- **Chat view**: bubbles for both directions with optimistic send (a ⏳ bubble first, the same id resent after 6 s without an ack, then a red tap-to-retry); the bot's bubbles carry the same **usage trailer** as the chat answers (`用量 12.3k tok · 本轮消费 ≈ ¥0.0021`, from the `tokenCost` projection); the top bar is the session title plus a connection dot and version; a waiting tool approval or question shows a notice above the composer.
- **Avatars and Markdown**: the first bubble of each speaker's consecutive group gets a circular avatar — the bundled whale icon for the bot, and in a 1:1 chat the user's Delta Chat profile picture (the snapshot's `user.avatar`); without a picture the app shows the name's first character. The avatar sits half in and half out of a semicircular notch in the bubble's top edge, with a 4px gap and R6 fillets. Messages render common Markdown: headings, bold / italic / strikethrough, inline and fenced code, links, quotes, lists and tasks, rules and tables.
- **Control row** (above the composer): 🤖 model · 🧠 reasoning effort · 🛡 access mode · 📚 context. Tapping one opens a bottom sheet picker (model first picks a provider, then a model; the current choice is marked ✓) and applies at once with the same rules as `/model`, `/effort` and `/mode`. It reads the snapshot's structured `controls`, not command text.
- **Pictures and voice**: the paperclip button opens an image picker (images above the webxdc update size limit are downscaled and turned into JPEG), the microphone button starts a recording on the first tap and sends it on the next (✕ cancels). Pictures join the session as image attachments; voice goes through the same transcription as a chat voice message and carries the audio file too. Text typed in the composer beforehand becomes the picture's caption. Uploads travel as base64 in a webxdc `upload` action, deduplicated and acked by action id.
- **Voice bubbles**: voice messages (from the chat or recorded in the mini-app) render as a voice bubble — microphone badge, 语音消息 + duration, a transcription chip, the transcript as the body, and a small note telling who transcribed it / that no speech was found / that it was not transcribed. The raw `[Delta Chat voice message …]` prompt header is not shown.
- **Recording on PC**: Delta Chat desktop currently denies webxdc microphone access outright (no OS prompt). The mini-app then explains it in a 无法录音 sheet and offers 选择音频文件… as a fallback (an audio/* file sent as a voice upload, within the webxdc update size limit); on phones the system prompt and recording work as before.
- **Session picker** (🗂, top right): workspaces with their sessions, the current one marked ✅, one other chats also use marked 🔗 (picking it only joins the sharing; the other chats keep it); tapping a row switches this chat to that session, and each group starts with “new session”.
- **New-session wizard**: menu → new session (or the “new session” row) opens a sheet to pick a **workspace** and a **mode** (agent preset: standard / chat / PTC / minimal / creator mode or a custom one), then “start a new session”; the next message creates the session in that workspace under that preset.
- **Session actions**: the ⋯ at the end of each session row opens pin / unpin, rename, archive / unarchive and delete (with a confirmation). Pinned sessions sort first (with a pin icon), archived ones live under a collapsible 已归档 section where they can be unarchived; deleting also removes the session's DSH files (a running session cannot be deleted).
- **Context switch** (chat preset): a `context-injection` icon in the toolbar. Tapping it offers 关闭上下文 — afterwards the model sees no earlier dialogue, only the current message; when turning it back on you pick whether the off-period dialogue is left out entirely, brought back in full, or only its latest turn.
- **Menu** (☰): session list, model, reasoning effort, access mode, new session, stop the running turn, status (a sheet with running state, address, relays, uptime, allowed users, chats), **message display**, about. “Message display” chooses where replies show: **both (default)**, **mini-app only** (no reply text in the chat), or **chat only** (no bot bubbles in the app); the choice is stored per chat in `state.json` → `webxdcPrefs`.

Communication uses the webxdc **update channel**: every message between the app and the bot is an ordinary end-to-end encrypted Delta Chat message in this chat — no third-party server, and no extra network permission (the webxdc sandbox forbids the app from reaching the network itself). The bot pushes whole state snapshots guarded by `seq`; actions carry a unique id the bot deduplicates and echoes back in `acked`, so resending is safe. To avoid flooding, pushes are coalesced (after 1 s of quiet, at most one per 4 s) and a snapshot stays under 90 KB and 40 messages, shedding the oldest first.

After editing `webxdc/index.html`, `webxdc/markdown.js` or `manifest.toml`, repack with `webxdc/build.ps1` (entries must stay flat names `index.html`, `markdown.js`, `manifest.toml` and `icon.png`).

### Commands

Send these as messages; Delta Chat apps make them tappable.

| Command | Result |
|---|---|
| `/help` | List commands |
| `/new` | Start a fresh session here; the old one stays in DSH (a running turn is not stopped) |
| `/stop` | Stop the running turn; switching sessions does not need it |
| `/clear` | Drop any messages waiting in the session queue |
| `/status` | Bot, relay and session status |
| `/current` | Show this chat's session |
| `/last [1-5]` | Show the latest answers |
| `/agents` | List the session's helpers and their last reports |
| `/sessions` | List workspaces; `/sessions 2` displays workspace 2's sessions; `/sessions 2 3` brings session 3 into this chat (`0` opens a new one). You can switch while a turn runs: the old session keeps running in the background, its answer stays there and is not sent to this chat |
| `/workspace <n>` | Open a fresh session in workspace n |
| `/fork [name]` | Make a new group with the same people and fork the session there |
| `/rename <name>` | In a group chat, change the group's name; in a one-to-one chat, change the session title |
| `/goal …` | Goal actions: `/goal <objective>`, `/goal edit <objective>`, `pause`, `resume`, `clear` |
| `/menu` | See the model, effort level, access setting and context together |
| `/model` | List providers; `/model 2` lists models from that provider; `/model 2 5` picks one |
| `/effort`, `/mode` | Works the same way for effort level and access setting |
| `/context` | Context use for the session |
| `/allow`, `/deny` | Answer a tool approval that is waiting |
| `/invite` | Show the invite link for the bot |
| `/id` | Show your key, the bot's key and the chat id |
| `/ping` | Check whether the bot answers |
| `/restart` | Reconnect to Delta Chat |
| `/app` | Send the mini-app (webxdc) into this chat |
| `dsh-deltachat reset` (CLI) | Delete the local account and recreate it |

## Graphical settings

The **Settings → Delta Chat** section (including the first-run setup step) provides:

- **Status card**: state, address, relays, connectivity, allowed/pending/chat counts, and the invite link with a copy button plus the **invite QR code** (scannable right from the page), with **Start / Stop** buttons for the bot (the `enabled` field, applied live) and a refresh;
- **Account mode**: create-on-relay vs. use-an-existing-account; in manual mode the mail address and password are stored as DSH credentials, never in configuration, and **custom IMAP/SMTP servers, ports and encryption** can be filled in (empty keeps the core's domain autoconfiguration; recreate the account after changing them to be sure they apply);
- **Relay list**: one domain per line, default `cm.project26.cc`;
- **Local message retention**: a day count (default 14, 0 = forever) controlling when messages leave this machine;
- **Allowed people**: allowlist add/remove (fingerprint plus name) and a **waiting for approval** list with one-click allow;
- **Danger zone**: a two-step confirmed *Delete account and recreate* — the local account is deleted and created anew (address and key change, chat bindings drop, the allowlist stays, the phone scans a new invite).

The same reset is available from the shell as `dsh-deltachat reset`. Status rides the plugin's own loopback route (`/dsh-deltachat/status`, reachable from loopback only); configuration writes go through DSH's standard settings channel and apply live.

A message that starts with `/` yet matches no command above (a path, for example) goes to the session as normal text.

## Sending from scripts, agents and additional plugins

Other plugins send through the `deltachatChats` Host service:

```js
await ctx.get('deltachatChats').send({
  to: 10,                       // chat id (/id in the chat shows it)
  text: 'Build finished',       // Markdown; made plain
  files: ['/abs/path/log.txt'],
  from: { job: 'nightly build' }, // or { sessionId } or { label }
  replyTo: 42,                  // optional: quote a message
})
```

Errors a retry cannot solve carry `retryable: false`. The message is also recorded in the session tied to that chat, without starting a turn, so the agent knows it went out; if the person quotes it later, the agent can tell which job or session sent it. `chats()` lists chats bound to sessions, and `invite()` returns the invite link.

Agents can use the `deltachat_send` tool, which offers the same options (plus `reaction` to react to a message). A session's answer already goes to its own chat, so the tool refuses text-only sends from a session into the chat it is bound to, and text it sent there with files is not repeated in the answer. From a shell:

```sh
dsh-deltachat send --chat 10 --job backup "Backup done"
dsh-deltachat send --chat 10 --file /tmp/report.pdf
dsh-deltachat react --chat 10 --reply-to 42 👍
dsh-deltachat chats
```

The command line talks to the running bot through a spool directory under `$DSH_HOME/deltachat`, so it needs no network access to DSH. A send made while DSH is stopped waits there and is delivered when the bot starts.

## Configuration

| Field | Default | |
|---|---|---|
| `enabled` | `true` | Whether the bot is active |
| `accountMode` | `relay` | `relay` (create on a relay) or `manual` (sign in to an existing account) |
| `setupDone` | `false` | Whether the first-run account choice has been made; while `false` the bot waits in `needs-setup` and creates nothing |
| `imapServer` / `imapPort` / `imapSecurity` | `''` / `0` / `automatic` | Custom IMAP server, port and encryption (`automatic`/`ssl`/`starttls`/`plain`) of a manual account; empty keeps the core's domain autoconfiguration |
| `smtpServer` / `smtpPort` / `smtpSecurity` | `''` / `0` / `automatic` | Custom SMTP server, port and encryption of a manual account; empty keeps the core's domain autoconfiguration |
| `deleteDeviceAfterDays` | `14` | Local message retention in days (the core's `delete_device_after`): messages are deleted from this machine after N days, `0` keeps them forever; applies to already stored messages too |
| `displayName` | `DSH` | Name shown in Delta Chat |
| `avatar` | | Full path of an image to use as the bot avatar |
| `relays` | `[cm.project26.cc]` | Chatmail relays, given by domain. A relay added here joins the bot's profile; one removed here stays in the profile |
| `allowedUsers` | `[]` | Items shaped like `{ fingerprint, name }` |
| `peopleFile` | | JSON file with a `deltachat_keys` object mapping fingerprints to names, for session titles |
| `cwd` | DSH's directory | Directory where new sessions start |
| `agentPreset` | | Preset for new sessions; blank uses the default |
| `mirrorTurns` | `true` | Show turns started elsewhere |
| `showCost` | `true` | Append the turn's usage and cost to the answer (needs `@local/dsh-token-cost`) |
| `busyMessages` | `steer` | `steer` or `queue` |
| `transcriber` | `dsh` | `dsh`, `command` or `off` |
| `transcribeLanguage` | | Language hint for DSH speech-to-text |
| `transcribeCommand` | `[]` | Program and arguments; `{file}` is the recording |
| `ffmpegPath` | `ffmpeg` | Decodes audio for DSH speech-to-text |

Every field applies live: changing one needs no DSH restart. Relays, name and avatar take effect at once.

Pick relays you expect to stay up; the [chatmail relay list](https://chatmail.at/relays) has many. Relays remove accounts after about 90 days without a login, which a running bot never allows to happen.

## Where files live

Everything is stored under `$DSH_HOME/deltachat/`:

- `accounts/` holds the Delta Chat profile, with the bot's private key and its message database. Keep it out of shared backups outside your control, and keep it when moving DSH: otherwise the bot gets a fresh address and key, and people have to scan a fresh invite.
- `state.json`: chat-to-session bindings, ignored contacts, and a log of messages sent by jobs and sessions.
- `status.json`: the bot's state and latest error, for diagnostics.
- `invite.txt`, `invite.svg`: the invite link and its QR code.
- `spool/`: requests that come from the command line.

The bot's log lines appear in DSH's output prefixed with `[dsh-deltachat-bot]`.

## Updates and removal

Update it like any DSH plugin. Every release locks the Delta Chat core at a tested version.

To remove it, remove the bundle from DSH, then delete `$DSH_HOME/deltachat/` unless you want to keep the bot's identity. Anyone who chatted with it can remove the chat in their app.

## Troubleshooting

- **No reply from the bot.** `dsh-deltachat status` shows whether it runs and lists ignored contacts; the common cause is an entry missing from `allowedUsers`. DSH's log contains lines prefixed `[dsh-deltachat-bot]`.
- **"no relay could create the Delta Chat profile".** None of the relays in `relays` could be reached or would take a new account. Try a different relay from the [relay list](https://chatmail.at/relays).
- **Core stopped.** The bot restarts it with a growing delay (5 s up to 5 min) and logs why it stopped.

## Development

```sh
npm install
npm test          # unit and bridge tests against a fake core and a fake Host
npm run e2e       # real relays: a bot and two throwaway accounts, all deleted afterwards
```

Each `npm run e2e` run creates fresh accounts on public relays; run it when message handling or the core changes, not over and over. Set `E2E_BOT_RELAYS` and `E2E_TESTER_RELAY` to choose other relays.

### Releases (CNB pipeline)

Pushing a `v<version>` tag runs the `tag_push` pipeline in [.cnb.yml](.cnb.yml): check that the tag matches `package.json` `version` (`v1.2.1` ↔ `1.2.1`) → run all tests → `node scripts/build-xdc.mjs` builds the webxdc mini-app → package the Windows x64 and Linux x64 offline bundles → `git:release` creates the Release → `cnbcool/attachments` uploads the assets → `tencentcom/git-sync` mirrors `main` and the tag to <https://github.com/imysl0/DSH-DC-Bridge> (credentials `GIT_USERNAME` / `GIT_ACCESS_TOKEN` from `linshi-2026/env`). On GitHub the tag then runs [.github/workflows/release.yml](.github/workflows/release.yml) on `ubuntu-latest`, which repeats the same packaging and publishes a same-named GitHub Release with `gh release`.

```sh
git tag v1.2.1
git push origin v1.2.1
```

| Release asset | What it is |
|---|---|
| `dsh-deltachat-<version>-offline-win-x64.zip` | Windows x64 offline bundle with the `@deltachat/stdio-rpc-server-win32-x64` core |
| `dsh-deltachat-<version>-offline-linux-x64.zip` | Linux x64 offline bundle with the `...linux-x64` core |
| `dsh-deltachat-<version>.xdc` | the webxdc mini-app, **platform independent**, also included in both offline zips |
| `SHA256SUMS.txt` | SHA-256 checksums |

**Offline bundles must be per platform**: the Delta Chat native core ships as per-`os-arch` npm packages (win32-x64 / linux-x64) and the binaries in `node_modules` cannot be mixed. The plugin's JavaScript and the `.xdc` are platform independent; the mini-app can be downloaded as a standalone `.xdc` without reinstalling the plugin.

## License

MIT. The core packages from Delta Chat use MPL-2.0.
