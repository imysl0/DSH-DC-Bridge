/** Editable plugin configuration. Every field is volatile: it is read live. */
import z from '@deepseek-ai/schemastery'
import { DEFAULT_RELAYS } from './constants.js'

export const Config = z.object({
  /** Whether the bot runs while this profile runs. */
  enabled: z.boolean().default(true).volatile(),
  /**
   * How the Delta Chat account comes to be: `relay` creates a chatmail
   * address on `relays`, `manual` signs in to an address and password stored
   * as credentials. The mode applies when the account is created, so a running
   * account changes mode through a reset.
   */
  accountMode: z.union(['relay', 'manual']).default('relay').volatile(),
  /**
   * Whether the first-run choice (relay or manual account) has been made.
   * While false a relay account waits in `needs-setup` and the settings
   * onboarding asks for it. A manual account with stored credentials also
   * counts as chosen, so an older missing flag cannot block startup.
   */
  setupDone: z.boolean().default(false).volatile(),
  /**
   * Custom IMAP server of a manual account (host or IP); empty lets the core
   * autoconfigure it from the address's domain. Manual mode only.
   */
  imapServer: z.string().default('').volatile(),
  /** Custom IMAP port of a manual account; 0 lets the core pick the default. */
  imapPort: z.number().min(0).max(65535).default(0).volatile(),
  /** IMAP encryption of a manual account: automatic, ssl, starttls or plain. */
  imapSecurity: z.union(['automatic', 'ssl', 'starttls', 'plain']).default('automatic').volatile(),
  /** Custom SMTP server of a manual account; empty lets the core autoconfigure it. */
  smtpServer: z.string().default('').volatile(),
  /** Custom SMTP port of a manual account; 0 lets the core pick the default. */
  smtpPort: z.number().min(0).max(65535).default(0).volatile(),
  /** SMTP encryption of a manual account: automatic, ssl, starttls or plain. */
  smtpSecurity: z.union(['automatic', 'ssl', 'starttls', 'plain']).default('automatic').volatile(),
  /**
   * Days before received and sent messages are deleted from this machine
   * (the core's `delete_device_after`); 0 keeps them forever. Applies to
   * messages already stored, not only new ones.
   */
  deleteDeviceAfterDays: z.number().min(0).default(2).volatile(),
  /**
   * Run the storage cleanup automatically: at startup and then once a day,
   * whenever the data directory is larger than the small auto-cleanup
   * threshold. The account, allowlist, chat bindings and live mini-app are
   * always kept.
   */
  autoCleanup: z.boolean().default(true).volatile(),
  /** Visible messages kept per chat by a cleanup (manual or automatic). */
  cleanupKeepMessages: z.number().min(1).default(50).volatile(),
  /** Mini-app snapshots kept per live instance by a cleanup. */
  cleanupKeepUpdates: z.number().min(1).default(3).volatile(),
  /** Name the bot shows in Delta Chat. */
  displayName: z.string().default('DSH').volatile(),
  /**
   * Language of the plugin's DSH settings UI: `auto` follows DeepSeek
   * Harness, `zh` and `en` override it. Unknown UI languages fall back to
   * Chinese.
   */
  language: z.union(['auto', 'zh', 'en']).default('auto').volatile(),
  /** Absolute path of a picture used as the bot's avatar; empty keeps the current one. */
  avatar: z.string().default('').volatile(),
  /**
   * Chatmail relays the bot keeps an address on, by domain. The first one that
   * works creates the profile; the others are added as extra relays, so the bot
   * stays reachable while one relay is down. Relays added here later are added
   * to the profile; removing one here leaves it in the profile.
   */
  relays: z.array(z.string()).default(DEFAULT_RELAYS).volatile(),
  /**
   * People who may talk to the bot, by OpenPGP key fingerprint (40 hex
   * characters, spaces allowed). `name` is how their messages are labelled for
   * the agent. Everyone else is ignored.
   */
  allowedUsers: z.array(z.object({
    fingerprint: z.string(),
    name: z.string().default(''),
  })).default([]).volatile(),
  /**
   * JSON file whose `deltachat_keys` object maps key fingerprints to the names
   * used in session titles (`DeltaChat-<name>-<task>`); empty uses the
   * `allowedUsers` name, then the contact's own name.
   */
  peopleFile: z.string().default('').volatile(),
  /** Working directory of sessions the bot creates. */
  cwd: z.string().default(process.cwd()).volatile(),
  /** Agent preset of sessions the bot creates; empty uses the Host default. */
  agentPreset: z.string().default('').volatile(),
  /**
   * Also show turns started elsewhere (Web UI, scheduled tasks, other plugins)
   * in the chat bound to their session.
   */
  mirrorTurns: z.boolean().default(true).volatile(),
  /**
   * Append the turn's token usage and estimated cost to the answer in the chat,
   * read from the `tokenCost` session projection. Needs the separately
   * installed `@local/dsh-token-cost` plugin; without it nothing is appended.
   */
  showCost: z.boolean().default(true).volatile(),
  /**
   * Messages sent while the session's turn runs: `steer` sends them into that
   * turn (as the Web UI does); `queue` holds them until the turn ends.
   */
  busyMessages: z.union(['steer', 'queue']).default('steer').volatile(),
  /**
   * How voice messages and audio files become text: `dsh` uses the DSH
   * speech-to-text service (decoded with ffmpeg), `command` runs
   * `transcribeCommand`, `off` passes only the file.
   */
  transcriber: z.union(['dsh', 'command', 'off']).default('dsh').volatile(),
  /** Language hint for the DSH speech-to-text service; empty uses its setting. */
  transcribeLanguage: z.string().default('').volatile(),
  /**
   * Program and arguments for `transcriber: command`, run without a shell.
   * `{file}` is replaced by the recording's path (appended when absent).
   */
  transcribeCommand: z.array(z.string()).default([]).volatile(),
  /** ffmpeg program used to decode recordings for the DSH service. */
  ffmpegPath: z.string().default('ffmpeg').volatile(),
})
