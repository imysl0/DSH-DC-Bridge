# Maintainer notes

## Layout

- `index.js` → `src/app.js`: the bot row (`deltachat-bot`). `createBridge(ctx, config, core)` holds the runtime: the Delta Chat profile, incoming messages, the chat → session map, turn delivery, the `deltachatChats` service and the spool. `apply` passes the real core; tests pass a fake one. The loopback HTTP routes (`/dsh-deltachat/status`, `/dsh-deltachat/account/reset`) and `resetAccount()` live here too.
- `client.js`: the Client half — the `settings.section` page, its icon, and the `settings.onboarding` first-run step. It reads and writes configuration through `ctx.remote.settings`, credentials through `ctx.remote.credentials`, and status through the loopback route; strings are registered in the locale service and styles use the `--dsw-alias-*` tokens.
- `src/core.js`: everything that talks to `deltachat-rpc-server` (spawning it, creating the profile on a relay or from manual credentials, the invite, fingerprints, the IO watchdog).
- `src/sessions.js`: DSH session helpers (create, resume, prompt, steer, record without a turn, titles, workspaces, access modes).
- `src/commands.js`: chat commands. `src/prompts.js`: agent questions and tool approvals answered from a chat.
- `src/inbound.js`: one Delta Chat message → prompt text and attachments. `src/text.js`: answers, Markdown → plain text, splitting.
- `src/identity.js`: key fingerprints and the sender line. `src/state.js`: `state.json`. `src/spool.js`: the request spool shared with `bin/dsh-deltachat.js`.
- `src/webxdc.js`: the mini-app bridge — app actions over webxdc status updates, whole state snapshots, push coalescing. `src/realtime.js` is its optional one-to-one webxdc realtime lane for live DSH reasoning; `webxdc/realtime.js` is the mini-app side (hello/ready, heartbeat, fallback). `webxdc/` holds the app sources (`index.html`, `realtime.js`, `markdown.js`, `manifest.toml`, `icon.png`) and `build.ps1`, which packs `dsh-deltachat.xdc` at the repository root; `/app` sends it.
- `src/models.js` and `src/voice.js` come from soffits/dsh-telegram-bot; keep them in step with it.
- `tools.js`: the `deltachat-bot-tools` row (`deltachat_send`).
- `vendor/deltachat-core/`: the shipped Delta Chat core, a self-hosted build (`linshi-2026/deltachat-core-rust`, branch `restore-unencrypted`, upstream 2.73 plus the unencrypted-chat removal reverted). `manifest.json` pins the version, asset name, size and SHA-256 per platform; the binaries themselves are committed so offline bundles need no download. `scripts/sync-core.mjs` verifies them and installs them over `node_modules/@deltachat/stdio-rpc-server-<platform>/`; `scripts/package-offline.mjs` bakes the same binary into each offline zip. npm still supplies the `@deltachat/jsonrpc-client` / `stdio-rpc-server` scaffolding, pinned to the matching 2.73.0.

## Checks

`npm test` (keep `--import ./test/home.js`: it points `DSH_HOME` at a temp directory), `npm run check`. `npm run e2e` uses real relays and creates throwaway accounts; run it after a core update or a change in how messages are sent or read, not as part of every change.

## Working on the project

- Code, comments and commit subjects are English; user-facing documentation (`README.md`, `docs/`) is Chinese-first (this is a locally-maintained fork). English copy that ships to the UI stays in `locale/` per language.
- Ordinary implementation choices are yours: decide, write the choice and its one-line reason in `docs/decisions.md` (replacing any line it supersedes), and mention it in your report.
- If a requested approach looks weaker than an alternative, say so with the reason before building it.
- Report each state separately: implemented, tested (which checks, which real run), committed, pushed, CI.
- Before writing any non-trivial component, look for maintained libraries and better approaches first, and record why in `docs/decisions.md`.
- The `deltachatChats.send({ to, text, files, from, replyTo, reaction })` contract and the `retryable: false` marker are public API for other plugins; change them only with a major version.
- Split a file by responsibility before it grows past about 500 lines. No dead code or bare `TODO`.
- README is for users; notes for maintainers go here or in `docs/`.

## Git and releases

- Conventional Commits, one-line subjects. Squash merges; delete the branch when merging.
- Releases: move `Unreleased` in `CHANGELOG.md` under the new version, bump `package.json`, merge, wait for green CI on `main`, then `npm publish`. Bump `@deltachat/stdio-rpc-server` and `@deltachat/jsonrpc-client` together (Dependabot groups them) and run `npm run e2e` before releasing a core update. A self-hosted core update means a new fork release: run `node scripts/sync-core.mjs --download`, update `vendor/deltachat-core/manifest.json` with the new version and SHA-256 values, install the matching npm client/scaffolding version, then run the tests and a real smoke test (the account database migration is one-way: back up `dc.db*` first).
