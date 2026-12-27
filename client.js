/**
 * Client half of dsh-deltachat: a Delta Chat page in the DSH settings panel
 * and the first-run account choice. Configuration and credentials go through
 * the standard `settings` and `credentials` remotes; runtime facts come from
 * the plugin's own loopback HTTP route.
 *
 * The module is plain JavaScript in the deployment's Client format: React
 * comes from the module table, styles use the host theme tokens, and every
 * string is registered in the locale service.
 */
window.__ModuleLoader__.load({
  id: 'dsh-deltachat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'plugin.deltachat'
    const ENTRY = 'deltachat-bot'
    const ADDRESS_REF = 'DELTACHAT_ACCOUNT_ADDRESS'
    const PASSWORD_REF = 'DELTACHAT_ACCOUNT_PASSWORD'
    const STATUS_PATH = '/dsh-deltachat/status'
    const RESET_PATH = '/dsh-deltachat/account/reset'
    const RELAYS_PATH = '/dsh-deltachat/relays'
    const STORAGE_PATH = '/dsh-deltachat/storage'

    const zh = {
      nav: 'Delta Chat',
      title: 'Delta Chat 机器人',
      statusTitle: '状态',
      startBot: '启动',
      stopBot: '停止',
      refresh: '刷新',
      loading: '加载中…',
      loadFailed: '读取失败：',
      state: {
        running: '运行中', starting: '启动中', 'needs-setup': '待完成初始设置', disabled: '已停用',
        error: '出错', restarting: '重启中', stopped: '已停止', unknown: '未知',
      },
      address: '地址',
      relaysLabel: '中继',
      edit: '修改',
      relaysEditTitle: '修改中继',
      relaysEditHint: '添加或删除这个账号正在使用的中继；最后一个中继不能删除。',
      relayLast: '最后一个中继不能删除。',
      relayDuplicate: '这个中继已经在列表中了。',
      relayDomainInvalid: '请输入中继域名，例如 cm.project26.cc。',
      relayFailed: '中继修改失败：',
      connectivity: '连接',
      connected: '已连接', connecting: '连接中', offline: '离线', unknown: '未知',
      allowedCount: '已授权',
      pendingCount: '待授权',
      chatCount: '聊天',
      inviteLabel: '邀请链接',
      copy: '复制',
      copied: '已复制。',
      qrAlt: '邀请二维码',
      qrButton: '二维码',
      modeTitle: '账号模式',
      modeRelay: '中继创建（chatmail）',
      modeRelayHint: '在所选中继上自动创建新地址；手机需扫描新邀请。',
      modeManual: '手动配置已有账号',
      modeManualHint: '用已有邮箱账号登录；地址与密码保存在 DSH 凭据中。',
      saveMode: '保存模式',
      modeApplied: '模式已保存。已运行的账号需「删除账号并重建」后生效。',
      credsTitle: '手动账号凭据',
      addressField: '邮箱地址',
      passwordField: '密码',
      addressPlaceholder: 'you@example.org',
      savedKeep: '已保存，留空则不修改',
      saveCredentials: '保存凭据',
      credsSaved: '凭据已保存，机器人正在连接…',
      serverTitle: '服务器（可选）',
      serverHint: '留空则由核心按地址域名自动配置；修改后建议「删除账号并重建」以确保生效。',
      imapLabel: 'IMAP',
      smtpLabel: 'SMTP',
      hostField: '服务器地址',
      portField: '端口',
      secAutomatic: '自动',
      secSsl: 'SSL/TLS',
      secStarttls: 'STARTTLS',
      secPlain: '明文（不加密）',
      saveServers: '保存服务器设置',
      portInvalid: '端口应为 0-65535 的数字。',
      relaysTitle: '中继列表',
      relaysHint: '每行一个域名；新建账号时使用第一个可用中继。',
      relaysPlaceholder: 'cm.project26.cc',
      saveRelays: '保存中继',
      retainTitle: '本地消息保留',
      retainHint: '多少天后从本机删除消息；0 表示永久保留。设置后对已存消息同样生效。',
      retainField: '天',
      saveRetain: '保存保留期',
      retainInvalid: '请填 0 或正整数天数。',
      storageTitle: '空间占用',
      storageTotal: '总计',
      storageLoading: '正在统计…',
      storageClean: '一键清理',
      storageCleaning: '清理中…',
      storageDone: '已清理，释放 {size}。',
      storageFailed: '清理失败：',
      storageHint: '清理会删除每个聊天较早的消息（保留数量见下方）、隐藏的快照邮件、旧的小程序实例、回收站残留和升级前备份，然后压缩数据库；账号、白名单、聊天绑定和当前小程序保留。清理时机器人会短暂重启。',
      autoCleanupLabel: '每日自动清理',
      autoCleanupHint: '启动时和之后每天检查一次；占用超过 5 MB 时自动执行同样的清理。',
      keepMessagesLabel: '每聊天保留消息',
      keepUpdatesLabel: '每实例保留快照',
      saveCleanup: '保存保留设置',
      cleanupCountInvalid: '请填正整数。',
      storage: {
        database: '消息数据库', wal: '数据库日志', blobs: '附件', backups: '旧备份', state: '状态与配置', spool: '命令队列', other: '其他',
      },
      allowedTitle: '允许的联系人',
      allowedHint: '只有列出的密钥指纹可以与机器人对话；其他人会被静默忽略。',
      fingerprintField: '密钥指纹',
      nameField: '名字（可选）',
      add: '添加',
      remove: '删除',
      pendingTitle: '等待授权',
      pendingEmpty: '没有等待授权的联系人。',
      allow: '允许',
      dangerTitle: '危险操作',
      reset: '删除账号并重建',
      resetConfirm: '确认删除并重建',
      resetCancel: '取消',
      resetHint: '删除本机账号并重新创建：地址和密钥会改变，聊天绑定清除，允许列表保留，手机需要重新扫描邀请。',
      resetDone: '账号已重建。',
      resetFailed: '重建失败：',
      saved: '已保存。',
      fpInvalid: '密钥指纹应为 40 或 64 个十六进制字符。',
      fpExists: '该指纹已在列表中。',
      relayInvalid: '请至少填写一个中继域名。',
      copyFailed: '复制失败，请手动选择链接。',
      onboardingTitle: '设置 Delta Chat 机器人',
      onboardingBody: '选择机器人账号的创建方式。之后可以随时在 设置 → Delta Chat 中修改。',
      chooseRelay: '中继创建',
      chooseRelayDesc: '自动在中继上创建新地址（默认 cm.project26.cc）',
      chooseManual: '手动配置账号',
      chooseManualDesc: '使用已有的邮箱地址和密码登录',
      later: '稍后再说',
      close: '关闭',
      languageTitle: '语言',
      languageHint: '插件设置页的显示语言；默认跟随 DeepSeek Harness，无法判断时使用中文。',
      languageAuto: '跟随 DeepSeek Harness',
      languageZh: '简体中文',
      languageEn: 'English',
    }

    const en = {
      nav: 'Delta Chat',
      title: 'Delta Chat bot',
      statusTitle: 'Status',
      startBot: 'Start',
      stopBot: 'Stop',
      refresh: 'Refresh',
      loading: 'Loading…',
      loadFailed: 'Loading failed: ',
      state: {
        running: 'Running', starting: 'Starting', 'needs-setup': 'Setup not finished', disabled: 'Disabled',
        error: 'Error', restarting: 'Restarting', stopped: 'Stopped', unknown: 'Unknown',
      },
      address: 'Address',
      relaysLabel: 'Relays',
      edit: 'Edit',
      relaysEditTitle: 'Edit relays',
      relaysEditHint: 'Add or remove relays used by this account. The last relay cannot be removed.',
      relayLast: 'The last relay cannot be removed.',
      relayDuplicate: 'That relay is already in the list.',
      relayDomainInvalid: 'Enter a relay domain, for example cm.project26.cc.',
      relayFailed: 'Relay change failed: ',
      connectivity: 'Connectivity',
      connected: 'Connected', connecting: 'Connecting', offline: 'Offline', unknown: 'Unknown',
      allowedCount: 'Allowed',
      pendingCount: 'Pending',
      chatCount: 'Chats',
      inviteLabel: 'Invite link',
      copy: 'Copy',
      copied: 'Copied.',
      qrAlt: 'Invite QR',
      qrButton: 'QR code',
      modeTitle: 'Account mode',
      modeRelay: 'Create on a relay (chatmail)',
      modeRelayHint: 'Creates a fresh address on the chosen relay; the phone scans a new invite.',
      modeManual: 'Use an existing account',
      modeManualHint: 'Signs in with an existing mail address and password stored as DSH credentials.',
      saveMode: 'Save mode',
      modeApplied: 'Mode saved. A running account changes after “Delete account and recreate”.',
      credsTitle: 'Manual account credentials',
      addressField: 'Mail address',
      passwordField: 'Password',
      addressPlaceholder: 'you@example.org',
      savedKeep: 'Saved — leave empty to keep it',
      saveCredentials: 'Save credentials',
      credsSaved: 'Credentials saved; the bot is connecting…',
      serverTitle: 'Servers (optional)',
      serverHint: 'Leave empty to let the core autoconfigure from the address domain; after changing, “Delete account and recreate” ensures it applies.',
      imapLabel: 'IMAP',
      smtpLabel: 'SMTP',
      hostField: 'Server address',
      portField: 'Port',
      secAutomatic: 'Automatic',
      secSsl: 'SSL/TLS',
      secStarttls: 'STARTTLS',
      secPlain: 'Plain (no encryption)',
      saveServers: 'Save server settings',
      portInvalid: 'A port is a number from 0 to 65535.',
      relaysTitle: 'Relays',
      relaysHint: 'One domain per line; the first reachable one creates the account.',
      relaysPlaceholder: 'cm.project26.cc',
      saveRelays: 'Save relays',
      retainTitle: 'Local message retention',
      retainHint: 'Days before messages are deleted from this machine; 0 keeps them forever. Applies to already stored messages too.',
      retainField: 'days',
      saveRetain: 'Save retention',
      retainInvalid: 'Enter 0 or a positive whole number of days.',
      storageTitle: 'Storage',
      storageTotal: 'Total',
      storageLoading: 'Measuring…',
      storageClean: 'Clean up',
      storageCleaning: 'Cleaning…',
      storageDone: 'Cleaned up, freed {size}.',
      storageFailed: 'Cleanup failed: ',
      storageHint: 'Cleanup deletes older messages (the counts are set below), hidden snapshot mails, old mini-app instances, trash leftovers and pre-upgrade backups, then compacts the database. The account, allowlist, chat bindings and current mini-app stay; the bot restarts briefly.',
      autoCleanupLabel: 'Daily automatic cleanup',
      autoCleanupHint: 'Checked at startup and once a day; runs the same cleanup when storage is over 5 MB.',
      keepMessagesLabel: 'Messages per chat',
      keepUpdatesLabel: 'Snapshots per instance',
      saveCleanup: 'Save retention',
      cleanupCountInvalid: 'Enter a positive whole number.',
      storage: {
        database: 'Message database', wal: 'Database journal', blobs: 'Attachments', backups: 'Old backups', state: 'State & config', spool: 'Command queue', other: 'Other',
      },
      allowedTitle: 'Allowed people',
      allowedHint: 'Only the listed key fingerprints may talk to the bot; everyone else is ignored silently.',
      fingerprintField: 'Key fingerprint',
      nameField: 'Name (optional)',
      add: 'Add',
      remove: 'Remove',
      pendingTitle: 'Waiting for approval',
      pendingEmpty: 'No contacts are waiting.',
      allow: 'Allow',
      dangerTitle: 'Danger zone',
      reset: 'Delete account and recreate',
      resetConfirm: 'Yes, delete and recreate',
      resetCancel: 'Cancel',
      resetHint: 'Deletes the local account and creates a new one: address and key change, chat bindings are dropped, the allowlist stays, and the phone scans a new invite.',
      resetDone: 'Account recreated.',
      resetFailed: 'Recreate failed: ',
      saved: 'Saved.',
      fpInvalid: 'A key fingerprint is 40 or 64 hexadecimal characters.',
      fpExists: 'That fingerprint is already listed.',
      relayInvalid: 'Enter at least one relay domain.',
      copyFailed: 'Copy failed; select the link manually.',
      onboardingTitle: 'Set up the Delta Chat bot',
      onboardingBody: 'Choose how the bot account is created. You can change this later in Settings → Delta Chat.',
      chooseRelay: 'Create on a relay',
      chooseRelayDesc: 'Creates a fresh address on a relay (cm.project26.cc by default)',
      chooseManual: 'Use an existing account',
      chooseManualDesc: 'Signs in with an existing mail address and password',
      later: 'Decide later',
      close: 'Close',
      languageTitle: 'Language',
      languageHint: 'Language of the plugin settings page. By default it follows DeepSeek Harness; when that language is unsupported, Chinese is used.',
      languageAuto: 'Follow DeepSeek Harness',
      languageZh: '简体中文',
      languageEn: 'English',
    }

    /**
     * Pick the plugin UI language. An explicit choice wins; `auto` follows the
     * DSH locale, but only Chinese and English are supported here, so other
     * DSH languages (and anything unreadable) fall back to Chinese.
     * @param choice - stored plugin language option.
     * @param dshLanguage - active DSH locale id.
     * @returns `zh` or `en`.
     */
    function resolvePluginLanguage(choice, dshLanguage) {
      if (choice === 'zh' || choice === 'en') return choice
      const tag = String(dshLanguage ?? '').toLowerCase()
      if (tag === 'en' || tag.startsWith('en-')) return 'en'
      if (tag === 'zh' || tag.startsWith('zh-')) return 'zh'
      return 'zh'
    }

    /**
     * Build a translator over our own dictionaries. The `state.<id>` keys are
     * nested in the dictionaries here, so dot lookup is intentional.
     * @param language - resolved plugin language.
     * @param fallback - DSH's translator, used only if a key is missing here.
     */
    function translatorFor(language, fallback) {
      const dictionary = language === 'en' ? en : zh
      return (key, params) => {
        let template = dictionary
        for (const part of String(key).split('.')) template = template?.[part]
        if (typeof template !== 'string') return fallback(key, params)
        if (params === undefined) return template
        return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
      }
    }

    /** @returns a short message for any thrown value. */
    function messageOf(error) {
      return error instanceof Error ? error.message : String(error?.message ?? error)
    }

    /** @returns the normalized 40/64-hex fingerprint, or ''. */
    function normalizeFingerprint(value) {
      const hex = String(value ?? '').replace(/[\s:]/gu, '').toUpperCase()
      return /^(?:[0-9A-F]{40}|[0-9A-F]{64})$/u.test(hex) ? hex : ''
    }

    /**
     * A fingerprint shortened for a list row: the first and last six characters,
     * the middle starred. The full value stays in `title` for a hover check.
     * @param value - a fingerprint, normalized or not.
     * @returns the shortened text, or the input when it is too short to shorten.
     */
    function maskFingerprint(value) {
      const text = String(value ?? '').replace(/[\s:]/gu, '').toUpperCase()
      return text.length > 14 ? `${text.slice(0, 6)}******${text.slice(-6)}` : text
    }

    /** @returns an SVG document as a data URL an `<img>` can render. */
    function qrDataUrl(svg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    }

    /**
     * A byte count for display, e.g. `9.65 MB`.
     * @param bytes - number of bytes.
     * @returns a short human-readable size.
     */
    function formatBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value < 0) return '—'
      if (value < 1024) return `${Math.round(value)} B`
      const units = ['KB', 'MB', 'GB', 'TB']
      let size = value
      let unit = -1
      do {
        size /= 1024
        unit += 1
      } while (size >= 1024 && unit < units.length - 1)
      const digits = size >= 100 ? 0 : size >= 10 ? 1 : 2
      return `${size.toFixed(digits)} ${units[unit]}`
    }

    /** Categories the storage card lists, in display order. */
    const STORAGE_PARTS = ['database', 'wal', 'blobs', 'backups', 'state', 'spool', 'other']

    /** @returns the status endpoint's JSON, or throws with the route's error. */
    async function fetchStatus() {
      const response = await fetch(STATUS_PATH, { headers: { accept: 'application/json' } })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
      return body
    }

    /** Component styles built from the host theme tokens. */
    const css = {
      page: { display: 'flex', flexDirection: 'column', gap: '14px', color: 'var(--dsw-alias-label-primary)', fontSize: '14px', lineHeight: '1.5' },
      card: { background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '10px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' },
      heading: { fontSize: '13px', fontWeight: '600', color: 'var(--dsw-alias-label-secondary)', textTransform: 'none', margin: 0 },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      stack: { display: 'flex', flexDirection: 'column', gap: '6px' },
      label: { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', minWidth: '84px' },
      value: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px', wordBreak: 'break-all' },
      // One label/value pair for a line of several compact facts.
      fact: { display: 'inline-flex', alignItems: 'baseline', gap: '6px', whiteSpace: 'nowrap' },
      factLabel: { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px' },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '12px', wordBreak: 'break-all' },
      muted: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' },
      input: { background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px', color: 'var(--dsw-alias-label-primary)', padding: '6px 8px', fontSize: '13px', minWidth: '0', flex: '1 1 200px' },
      // A single-line field under its own label: no flex basis, which in a
      // column stack would become a 200px tall box.
      field: { background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px', color: 'var(--dsw-alias-label-primary)', padding: '6px 8px', fontSize: '13px', width: '100%', boxSizing: 'border-box' },
      textarea: { background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px', color: 'var(--dsw-alias-label-primary)', padding: '6px 8px', fontSize: '13px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', resize: 'vertical', minHeight: '54px' },
      button: { background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px', color: 'var(--dsw-alias-label-primary)', padding: '6px 12px', fontSize: '13px', cursor: 'pointer' },
      primary: { background: 'var(--dsw-alias-brand-primary)', border: '1px solid transparent', borderRadius: '6px', color: '#fff', padding: '6px 12px', fontSize: '13px', cursor: 'pointer' },
      danger: { background: 'var(--dsw-alias-state-error-primary)', border: '1px solid transparent', borderRadius: '6px', color: '#fff', padding: '6px 12px', fontSize: '13px', cursor: 'pointer' },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', wordBreak: 'break-all' },
      success: { color: 'var(--dsw-alias-state-success-primary)', fontSize: '13px' },
      choice: { background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '10px', padding: '12px 14px', textAlign: 'left', cursor: 'pointer', color: 'var(--dsw-alias-label-primary)', display: 'flex', flexDirection: 'column', gap: '4px' },
      choiceTitle: { fontSize: '14px', fontWeight: '600' },
      overlay: { position: 'fixed', inset: '0', background: 'rgba(0, 0, 0, 0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '16px' },
      modal: { background: 'var(--dsw-alias-bg-overlay)', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', padding: '20px', width: 'min(460px, 100%)', boxShadow: '0 12px 40px rgba(0, 0, 0, 0.3)', color: 'var(--dsw-alias-label-primary)', display: 'flex', flexDirection: 'column', gap: '12px' },
    }

    /**
     * The page's data: configuration through the settings remote, credentials
     * through the credential remote, and runtime facts through the route.
     * @param ctx - Client plugin context (closed over by the components).
     * @returns the state and actions the components render.
     */
    function useBot(ctx, baseT) {
      const [config, setConfig] = React.useState(null)
      const [relays, setRelays] = React.useState('')
      const [status, setStatus] = React.useState(null)
      const [storage, setStorage] = React.useState(null)
      const [credInfo, setCredInfo] = React.useState({})
      const [draft, setDraft] = React.useState({
        fingerprint: '', name: '', address: '', password: '',
        imapServer: '', imapPort: '', imapSecurity: 'automatic',
        smtpServer: '', smtpPort: '', smtpSecurity: 'automatic',
        retainDays: '2',
        keepMessages: '50', keepUpdates: '3',
      })
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState('')
      const [error, setError] = React.useState('')
      const mounted = React.useRef(true)
      const subscribeLocale = React.useCallback((listener) => ctx.locale.subscribe(listener), [ctx])
      const getLocaleSnapshot = React.useCallback(() => ctx.locale.getSnapshot(), [ctx])
      const localeSnapshot = React.useSyncExternalStore(subscribeLocale, getLocaleSnapshot, getLocaleSnapshot)
      const t = React.useMemo(
        () => translatorFor(resolvePluginLanguage(config?.value?.language, localeSnapshot.active), baseT),
        [config?.value?.language, localeSnapshot.active, baseT],
      )
      React.useEffect(() => () => { mounted.current = false }, [])

      const applyNamespace = React.useCallback((ns) => {
        setConfig({ value: ns.value ?? {}, revision: ns.revision })
        setRelays((Array.isArray(ns.value?.relays) && ns.value.relays.length > 0 ? ns.value.relays : ['cm.project26.cc']).join('\n'))
        setDraft((current) => ({
          ...current,
          imapServer: String(ns.value?.imapServer ?? ''),
          imapPort: ns.value?.imapPort ? String(ns.value.imapPort) : '',
          imapSecurity: ns.value?.imapSecurity ?? 'automatic',
          smtpServer: String(ns.value?.smtpServer ?? ''),
          smtpPort: ns.value?.smtpPort ? String(ns.value.smtpPort) : '',
          smtpSecurity: ns.value?.smtpSecurity ?? 'automatic',
          retainDays: ns.value?.deleteDeviceAfterDays !== undefined ? String(ns.value.deleteDeviceAfterDays) : '2',
          keepMessages: ns.value?.cleanupKeepMessages !== undefined ? String(ns.value.cleanupKeepMessages) : '50',
          keepUpdates: ns.value?.cleanupKeepUpdates !== undefined ? String(ns.value.cleanupKeepUpdates) : '3',
        }))
      }, [])

      const loadConfig = React.useCallback(async () => {
        try {
          const res = await ctx.remote.settings.describe()
          if (!res.ok) throw new Error(res.error.message)
          const ns = res.value.namespaces.find((entry) => entry.ns === ENTRY)
          if (ns === undefined) throw new Error(ENTRY)
          applyNamespace(ns)
        } catch (caught) {
          if (mounted.current) setError(`${t('loadFailed')}${messageOf(caught)}`)
        }
      }, [ctx, applyNamespace, t])

      const loadStatus = React.useCallback(async () => {
        try {
          const facts = await fetchStatus()
          if (mounted.current) setStatus(facts)
        } catch (caught) {
          if (mounted.current) setError(`${t('loadFailed')}${messageOf(caught)}`)
        }
      }, [t])

      const loadStorage = React.useCallback(async () => {
        try {
          const response = await fetch(STORAGE_PATH, { headers: { accept: 'application/json' } })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
          if (mounted.current) setStorage(body)
        } catch (caught) {
          if (mounted.current) setError(`${t('loadFailed')}${messageOf(caught)}`)
        }
      }, [t])

      const loadCredentials = React.useCallback(async () => {
        try {
          const res = await ctx.remote.credentials.describe([ADDRESS_REF, PASSWORD_REF])
          if (res.ok && mounted.current) setCredInfo(res.value)
        } catch {
          // The credential surface is optional; the inputs stay writable.
        }
      }, [ctx])

      React.useEffect(() => {
        void loadConfig()
        void loadStatus()
        void loadStorage()
        void loadCredentials()
      }, [loadConfig, loadStatus, loadStorage, loadCredentials])

      /** Refresh runtime facts now and once more after the bot reacted. */
      const refreshSoon = React.useCallback(() => {
        void loadStatus()
        const timer = setTimeout(() => { void loadStatus() }, 2000)
        return () => clearTimeout(timer)
      }, [loadStatus])

      /**
       * Write configuration fields through the settings remote.
       * @param patch - fields to merge into the user layer.
       * @returns whether the write went through.
       */
      const saveConfig = React.useCallback(async (patch) => {
        setBusy(true)
        setError('')
        setNotice('')
        try {
          let res = await ctx.remote.settings.update(ENTRY, patch, config?.revision)
          if (!res.ok && res.error.code === 'settings/conflict') {
            await loadConfig()
            res = await ctx.remote.settings.update(ENTRY, patch, undefined)
          }
          if (!res.ok) throw new Error(res.error.message)
          applyNamespace(res.value)
          if (mounted.current) setNotice(t('saved'))
          refreshSoon()
          return true
        } catch (caught) {
          if (mounted.current) setError(messageOf(caught))
          return false
        } finally {
          if (mounted.current) setBusy(false)
        }
      }, [ctx, config, applyNamespace, loadConfig, refreshSoon, t])

      const manualCredentials = credInfo[ADDRESS_REF]?.configured === true && credInfo[PASSWORD_REF]?.configured === true
      // A stored manual login means the old profile already made its first-run
      // choice, even if an earlier client save left setupDone false.
      React.useEffect(() => {
        if (!manualCredentials) return
        if (config?.value?.accountMode !== 'manual' || config.value.setupDone === true) return
        void saveConfig({ setupDone: true })
      }, [manualCredentials, config, saveConfig])

      /**
       * Store the manual account's address and password as credentials.
       * @returns whether both writes went through.
       */
      const saveCredentials = React.useCallback(async () => {
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const writes = []
          if (draft.address.trim().length > 0) writes.push(ctx.remote.credentials.set(ADDRESS_REF, draft.address.trim()))
          if (draft.password.length > 0) writes.push(ctx.remote.credentials.set(PASSWORD_REF, draft.password))
          for (const write of writes) {
            const res = await write
            if (!res.ok) throw new Error(res.error.message)
          }
          setDraft((current) => ({ ...current, address: '', password: '' }))
          await loadCredentials()
          if (config?.value?.accountMode === 'manual' && config.value.setupDone !== true) {
            const completed = await saveConfig({ setupDone: true })
            if (!completed) return false
          }
          if (mounted.current) setNotice(t('credsSaved'))
          refreshSoon()
          return true
        } catch (caught) {
          if (mounted.current) setError(messageOf(caught))
          return false
        } finally {
          if (mounted.current) setBusy(false)
        }
      }, [ctx, draft, loadCredentials, refreshSoon, t, config, saveConfig])

      /**
       * Delete the account and create a fresh one through the reset route.
       * @returns whether the reset went through.
       */
      const resetAccount = React.useCallback(async () => {
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const response = await fetch(RESET_PATH, { method: 'POST' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
          if (mounted.current) setNotice(t('resetDone'))
          await Promise.all([loadConfig(), loadStatus()])
          return true
        } catch (caught) {
          if (mounted.current) setError(`${t('resetFailed')}${messageOf(caught)}`)
          return false
        } finally {
          if (mounted.current) setBusy(false)
        }
      }, [loadConfig, loadStatus, t])

      /**
       * Delete old messages, snapshots, trash and backups, then compact the
       * database through the storage route.
       * @returns whether the cleanup went through.
       */
      const cleanupStorage = React.useCallback(async () => {
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const response = await fetch(STORAGE_PATH, { method: 'POST' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok !== true) throw new Error(body.error ?? `HTTP ${response.status}`)
          if (mounted.current) {
            if (body.after !== undefined) setStorage(body.after)
            const released = Math.max(0, Number(body.before?.totalBytes ?? 0) - Number(body.after?.totalBytes ?? 0))
            setNotice(t('storageDone', { size: formatBytes(released) }))
          }
          await Promise.all([loadStatus(), loadStorage()])
          return true
        } catch (caught) {
          if (mounted.current) setError(`${t('storageFailed')}${messageOf(caught)}`)
          return false
        } finally {
          if (mounted.current) setBusy(false)
        }
      }, [loadStatus, loadStorage, t])

      return {
        config, relays, setRelays, status, storage, credInfo, draft, setDraft,
        busy, notice, error, setError, setNotice,
        loadConfig, loadStatus, loadStorage, loadCredentials, saveConfig, saveCredentials, resetAccount, cleanupStorage, refreshSoon, t,
      }
    }

    /** Apply(ctx) builds the components over the context and locale. */
    return {
      inject: ['slots', 'locale', 'remote', 'remote.settings', 'remote.credentials'],
      apply(ctx) {
        const disposers = [
          ctx.locale.register(NS, 'zh', zh),
          ctx.locale.register(NS, 'en', en),
        ]
        ctx.effect(() => () => {
          for (const dispose of disposers) {
            try { dispose?.() } catch { /* already gone */ }
          }
        }, 'dsh-deltachat: locale')
        const baseT = ctx.locale.bind(NS)

        /** A labelled value row. */
        function fact(label, value) {
          return h('div', { style: css.row },
            h('span', { style: css.label }, label),
            h('span', { style: css.value }, value))
        }

        /** One label/value pair that shares a line with other pairs. */
        function miniFact(label, value) {
          return h('span', { style: css.fact },
            h('span', { style: css.factLabel }, label),
            h('span', { style: css.value }, value))
        }

        /** A muted dot between compact facts. */
        function dot() {
          return h('span', { style: css.muted }, '·')
        }

        /** The settings page. */
        function Section() {
          const bot = useBot(ctx, baseT)
          const { config, status, credInfo, draft, setDraft, busy, notice, error } = bot
          const t = bot.t
          const [resetArmed, setResetArmed] = React.useState(false)
          const [cleaning, setCleaning] = React.useState(false)
          const [qrOpen, setQrOpen] = React.useState(false)
          const [relaysOpen, setRelaysOpen] = React.useState(false)
          const [relayInput, setRelayInput] = React.useState('')
          const [relayBusy, setRelayBusy] = React.useState(false)
          const [relayError, setRelayError] = React.useState('')
          React.useEffect(() => {
            if (!qrOpen) return undefined
            const onKey = (event) => { if (event.key === 'Escape') setQrOpen(false) }
            window.addEventListener('keydown', onKey)
            return () => window.removeEventListener('keydown', onKey)
          }, [qrOpen])
          React.useEffect(() => {
            if (!relaysOpen) return undefined
            const onKey = (event) => { if (event.key === 'Escape' && !relayBusy) setRelaysOpen(false) }
            window.addEventListener('keydown', onKey)
            return () => window.removeEventListener('keydown', onKey)
          }, [relaysOpen, relayBusy])
          const configuredMode = config?.value?.accountMode === 'manual' ? 'manual' : 'relay'
          const languageChoice = config?.value?.language === 'en' || config?.value?.language === 'zh'
            ? config.value.language
            : 'auto'
          const [modeChoice, setModeChoice] = React.useState(null)
          const mode = modeChoice ?? configuredMode
          // Choosing "manual" in the radio and then saving the credentials
          // should finish setup in one go, even if "save mode" was skipped.
          const saveManualCredentials = async () => {
            if (!(await bot.saveCredentials())) return
            const value = bot.config?.value
            if (value?.accountMode !== 'manual' || value?.setupDone !== true) {
              await bot.saveConfig({ accountMode: 'manual', setupDone: true })
            }
          }
          const allowed = Array.isArray(config?.value?.allowedUsers) ? config.value.allowedUsers : []
          const pending = Array.isArray(status?.pending) ? status.pending : []
          const stateKey = status === null
            ? null
            : (typeof status.state === 'string' && status.state.length > 0
              ? status.state
              : (status.running === true ? 'running' : 'unknown'))
          const stateLabel = stateKey === null
            ? t('loading')
            : (t(`state.${stateKey}`) === `state.${stateKey}` ? stateKey : t(`state.${stateKey}`))
          const connectivity = typeof status?.connectivity === 'number'
            ? (status.connectivity >= 4000 ? t('connected') : status.connectivity >= 3000 ? t('connecting') : status.connectivity >= 2000 ? t('connecting') : t('offline'))
            : t('unknown')
          const activeRelays = Array.isArray(status?.relays) ? status.relays.map((address) => String(address)) : []
          const relayDomainOf = (address) => {
            const text = String(address ?? '').trim().toLowerCase()
            const at = text.lastIndexOf('@')
            return at >= 0 ? text.slice(at + 1) : text
          }

          /**
           * Apply one relay change to the running Delta Chat profile through the
           * loopback route, then merge that change into the persisted config.
           */
          const changeRelay = async (payload) => {
            if (relayBusy) return false
            setRelayBusy(true)
            setRelayError('')
            try {
              const response = await fetch(RELAYS_PATH, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(payload),
              })
              const body = await response.json().catch(() => ({}))
              if (!response.ok || body.ok !== true) throw new Error(body.error ?? `HTTP ${response.status}`)
              const actual = Array.isArray(body.relays) ? body.relays.map((address) => String(address)) : []
              const previous = Array.isArray(config?.value?.relays)
                ? config.value.relays.map((value) => String(value).trim().toLowerCase()).filter((value) => value.length > 0)
                : null
              if (previous !== null) {
                let next = previous
                if (payload.op === 'add') {
                  next = [...new Set([...previous, payload.relay])]
                } else {
                  const domain = relayDomainOf(payload.addr)
                  if (!actual.some((address) => relayDomainOf(address) === domain)) {
                    next = previous.filter((value) => value !== domain)
                  }
                }
                if (next.join('\n') !== previous.join('\n')) await bot.saveConfig({ relays: next })
              }
              await bot.loadStatus()
              if (payload.op === 'add') setRelayInput('')
              return true
            } catch (caught) {
              setRelayError(`${t('relayFailed')}${messageOf(caught)}`)
              return false
            } finally {
              setRelayBusy(false)
            }
          }

          const addRelay = () => {
            const domain = String(relayInput).trim().toLowerCase()
            if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(domain)) {
              setRelayError(t('relayDomainInvalid'))
              return
            }
            if (activeRelays.some((address) => relayDomainOf(address) === domain)) {
              setRelayError(t('relayDuplicate'))
              return
            }
            void changeRelay({ op: 'add', relay: domain })
          }

          const removeRelay = (address) => {
            if (activeRelays.length <= 1) {
              setRelayError(t('relayLast'))
              return
            }
            void changeRelay({ op: 'remove', addr: address })
          }

          const saveRelays = () => {
            const list = bot.relays.split('\n').map((line) => line.trim().toLowerCase()).filter((line) => line.length > 0)
            if (list.length === 0) {
              bot.setError(t('relayInvalid'))
              return
            }
            void bot.saveConfig({ relays: list })
          }

          const saveRetain = () => {
            const days = Number(draft.retainDays)
            if (!Number.isInteger(days) || days < 0) {
              bot.setError(t('retainInvalid'))
              return
            }
            void bot.saveConfig({ deleteDeviceAfterDays: days })
          }

          const saveCleanupCounts = () => {
            const keepMessages = Number(draft.keepMessages)
            const keepUpdates = Number(draft.keepUpdates)
            if (!Number.isInteger(keepMessages) || keepMessages < 1 || !Number.isInteger(keepUpdates) || keepUpdates < 1) {
              bot.setError(t('cleanupCountInvalid'))
              return
            }
            void bot.saveConfig({ cleanupKeepMessages: keepMessages, cleanupKeepUpdates: keepUpdates })
          }

          const parsePort = (value) => {
            const text = String(value).trim()
            if (text === '') return 0
            const number = Number.parseInt(text, 10)
            return Number.isInteger(number) && number >= 0 && number <= 65535 ? number : Number.NaN
          }

          const saveServers = () => {
            const imapPort = parsePort(draft.imapPort)
            const smtpPort = parsePort(draft.smtpPort)
            if (!Number.isInteger(imapPort) || !Number.isInteger(smtpPort)) {
              bot.setError(t('portInvalid'))
              return
            }
            void bot.saveConfig({
              imapServer: draft.imapServer.trim(),
              imapPort,
              imapSecurity: draft.imapSecurity,
              smtpServer: draft.smtpServer.trim(),
              smtpPort,
              smtpSecurity: draft.smtpSecurity,
            })
          }

          /** One IMAP or SMTP row: host, port and encryption. */
          const serverRow = (kind) => {
            const label = t(kind === 'imap' ? 'imapLabel' : 'smtpLabel')
            const set = (field) => (event) => setDraft((current) => ({ ...current, [field]: event.target.value }))
            return h('div', { style: css.stack },
              h('span', { style: css.label }, label),
              h('div', { style: css.row },
                h('input', {
                  style: { ...css.input, flex: '2 1 170px' },
                  placeholder: t('hostField'), value: draft[`${kind}Server`], disabled: busy, spellcheck: 'false',
                  onChange: set(`${kind}Server`),
                }),
                h('input', {
                  style: { ...css.input, flex: '0 1 96px' },
                  type: 'number', min: '0', max: '65535', placeholder: t('portField'),
                  value: draft[`${kind}Port`], disabled: busy,
                  onChange: set(`${kind}Port`),
                }),
                h('select', {
                  style: { ...css.input, flex: '0 1 160px' },
                  value: draft[`${kind}Security`], disabled: busy,
                  onChange: set(`${kind}Security`),
                },
                h('option', { value: 'automatic' }, t('secAutomatic')),
                h('option', { value: 'ssl' }, t('secSsl')),
                h('option', { value: 'starttls' }, t('secStarttls')),
                h('option', { value: 'plain' }, t('secPlain')))))
          }

          const addAllowed = () => {
            const fingerprint = normalizeFingerprint(draft.fingerprint)
            if (fingerprint === '') {
              bot.setError(t('fpInvalid'))
              return
            }
            if (allowed.some((entry) => normalizeFingerprint(entry.fingerprint) === fingerprint)) {
              bot.setError(t('fpExists'))
              return
            }
            void bot.saveConfig({ allowedUsers: [...allowed, { fingerprint, name: draft.name.trim() }] })
              .then((ok) => { if (ok) setDraft((current) => ({ ...current, fingerprint: '', name: '' })) })
          }

          const removeAllowed = (fingerprint) => {
            void bot.saveConfig({ allowedUsers: allowed.filter((entry) => normalizeFingerprint(entry.fingerprint) !== fingerprint) })
          }

          const allowPending = (entry) => {
            const fingerprint = normalizeFingerprint(entry.fingerprint)
            if (fingerprint === '' || allowed.some((item) => normalizeFingerprint(item.fingerprint) === fingerprint)) return
            void bot.saveConfig({ allowedUsers: [...allowed, { fingerprint, name: String(entry.displayName ?? '').trim() }] })
          }

          const copyInvite = async () => {
            try {
              await navigator.clipboard.writeText(status.invite)
              bot.setNotice(t('copied'))
            } catch {
              bot.setError(t('copyFailed'))
            }
          }

          return h('div', { style: css.page },
            h('h3', { style: { ...css.heading, fontSize: '16px', color: 'var(--dsw-alias-label-primary)' } }, t('title')),
            error ? h('div', { style: css.error }, error) : null,
            notice ? h('div', { style: css.success }, notice) : null,

            // ---- language of this settings page ----
            h('section', { style: css.card },
              h('span', { style: css.heading }, t('languageTitle')),
              h('span', { style: css.muted }, t('languageHint')),
              h('div', { style: css.row },
                h('select', {
                  style: { ...css.input, flex: '0 1 280px' },
                  value: languageChoice,
                  disabled: busy,
                  onChange: (event) => {
                    void bot.saveConfig({ language: event.target.value }).then((saved) => {
                      if (saved) bot.setNotice('')
                    })
                  },
                },
                h('option', { value: 'auto' }, t('languageAuto')),
                h('option', { value: 'zh' }, t('languageZh')),
                h('option', { value: 'en' }, t('languageEn'))))),

            // ---- status ----
            h('section', { style: css.card },
              h('div', { style: css.row },
                h('span', { style: { ...css.heading, flex: '1 1 auto' } }, t('statusTitle')),
                h('button', {
                  style: css.button,
                  disabled: busy || status === null || status.state !== 'disabled',
                  onClick: () => void bot.saveConfig({ enabled: true }),
                }, t('startBot')),
                h('button', {
                  style: css.button,
                  disabled: busy || status === null || status.state === 'disabled',
                  onClick: () => void bot.saveConfig({ enabled: false }),
                }, t('stopBot')),
                h('button', { style: css.button, disabled: busy, onClick: () => void bot.loadStatus() }, t('refresh'))),
              status === null
                ? h('div', { style: css.muted }, t('loading'))
                : h('div', { style: css.stack },
                  fact(t('statusTitle'), stateLabel),
                  status.detail ? h('div', { style: css.muted }, status.detail) : null,
                  status.primary ? fact(t('address'), status.primary) : null,
                  Array.isArray(status.relays) && status.relays.length > 0
                    ? h('div', { style: css.row },
                      h('span', { style: css.label }, t('relaysLabel')),
                      h('span', { style: { ...css.value, flex: '1 1 auto' } }, status.relays.map((addr) => String(addr).split('@')[1] ?? addr).join(', ')),
                      h('button', {
                        style: css.button, disabled: busy || relayBusy,
                        onClick: () => {
                          setRelayError('')
                          setRelayInput('')
                          setRelaysOpen(true)
                          void bot.loadStatus()
                        },
                      }, t('edit')))
                    : null,
                  h('div', { style: css.row },
                    miniFact(t('connectivity'), connectivity),
                    dot(),
                    miniFact(t('allowedCount'), String(status.allowedUsers ?? 0)),
                    dot(),
                    miniFact(t('pendingCount'), String(pending.length)),
                    dot(),
                    miniFact(t('chatCount'), String(status.chats ?? 0))),
                  typeof status.invite === 'string'
                    ? h('div', { style: css.row },
                      h('span', { style: css.label }, t('inviteLabel')),
                      h('button', { style: css.button, onClick: () => void copyInvite() }, t('copy')),
                      typeof status.qr === 'string'
                        ? h('button', { style: css.button, onClick: () => setQrOpen(true) }, t('qrButton'))
                        : null)
                    : null)),

            // ---- account mode ----
            h('section', { style: css.card },
              h('span', { style: css.heading }, t('modeTitle')),
              h('div', { style: css.stack },
                h('label', { style: css.row },
                  h('input', {
                    type: 'radio', name: 'deltachat-mode', checked: mode === 'relay', disabled: busy,
                    onChange: () => setModeChoice('relay'),
                  }),
                  h('span', { style: css.value }, t('modeRelay'))),
                h('span', { style: css.muted }, t('modeRelayHint')),
                h('label', { style: css.row },
                  h('input', {
                    type: 'radio', name: 'deltachat-mode', checked: mode === 'manual', disabled: busy,
                    onChange: () => setModeChoice('manual'),
                  }),
                  h('span', { style: css.value }, t('modeManual'))),
                h('span', { style: css.muted }, t('modeManualHint'))),
              h('div', { style: css.row },
                h('button', {
                  style: css.primary, disabled: busy || modeChoice === null,
                  onClick: () => {
                    void bot.saveConfig({ accountMode: mode, setupDone: true }).then((ok) => {
                      if (ok) {
                        setModeChoice(null)
                        bot.setNotice(t('modeApplied'))
                      }
                    })
                  },
                }, t('saveMode')),
                h('span', { style: css.muted }, mode === 'relay' ? t('modeRelay') : t('modeManual')))),

            // ---- manual credentials ----
            mode === 'manual'
              ? h('section', { style: css.card },
                h('span', { style: css.heading }, t('credsTitle')),
                h('div', { style: css.stack },
                  h('span', { style: css.label }, t('addressField')),
                  h('input', {
                    style: css.field, type: 'text', autocomplete: 'off', spellcheck: 'false',
                    placeholder: credInfo[ADDRESS_REF]?.configured ? t('savedKeep') : t('addressPlaceholder'),
                    value: draft.address, disabled: busy,
                    onChange: (event) => setDraft((current) => ({ ...current, address: event.target.value })),
                  })),
                h('div', { style: css.stack },
                  h('span', { style: css.label }, t('passwordField')),
                  h('input', {
                    style: css.field, type: 'password', autocomplete: 'new-password',
                    placeholder: credInfo[PASSWORD_REF]?.configured ? t('savedKeep') : '••••••••',
                    value: draft.password, disabled: busy,
                    onChange: (event) => setDraft((current) => ({ ...current, password: event.target.value })),
                  })),
                h('div', { style: css.row },
                  h('button', { style: css.primary, disabled: busy || (draft.address.trim().length === 0 && draft.password.length === 0), onClick: () => void saveManualCredentials() }, t('saveCredentials'))))
              : null,

            // ---- optional custom servers (manual accounts) ----
            mode === 'manual'
              ? h('section', { style: css.card },
                h('span', { style: css.heading }, t('serverTitle')),
                h('span', { style: css.muted }, t('serverHint')),
                serverRow('imap'),
                serverRow('smtp'),
                h('div', { style: css.row },
                  h('button', { style: css.primary, disabled: busy, onClick: saveServers }, t('saveServers'))))
              : null,

            // ---- relays ----
            h('section', { style: css.card },
              h('span', { style: css.heading }, t('relaysTitle')),
              h('span', { style: css.muted }, t('relaysHint')),
              h('textarea', {
                style: css.textarea, spellcheck: 'false', value: bot.relays, disabled: busy,
                placeholder: t('relaysPlaceholder'),
                onChange: (event) => bot.setRelays(event.target.value),
              }),
              h('div', { style: css.row },
                h('button', { style: css.primary, disabled: busy, onClick: saveRelays }, t('saveRelays')))),

            // ---- local message retention ----
            h('section', { style: css.card },
              h('span', { style: css.heading }, t('retainTitle')),
              h('span', { style: css.muted }, t('retainHint')),
              h('div', { style: css.row },
                h('input', {
                  style: { ...css.input, flex: '0 1 120px' },
                  type: 'number', min: '0', step: '1', placeholder: t('retainField'),
                  value: draft.retainDays, disabled: busy,
                  onChange: (event) => setDraft((current) => ({ ...current, retainDays: event.target.value })),
                }),
                h('button', { style: css.primary, disabled: busy, onClick: saveRetain }, t('saveRetain')))),

            // ---- storage usage and one-click cleanup ----
            h('section', { style: css.card },
              h('div', { style: css.row },
                h('span', { style: { ...css.heading, flex: '1 1 auto' } }, t('storageTitle')),
                bot.storage === null
                  ? h('span', { style: css.muted }, t('storageLoading'))
                  : h('span', { style: css.value }, `${t('storageTotal')} ${formatBytes(bot.storage.totalBytes)}`),
                h('button', { style: css.button, disabled: busy, onClick: () => void bot.loadStorage() }, t('refresh')),
                h('button', {
                  style: css.danger,
                  disabled: busy || bot.storage === null,
                  onClick: () => {
                    setCleaning(true)
                    void bot.cleanupStorage().finally(() => setCleaning(false))
                  },
                }, cleaning ? t('storageCleaning') : t('storageClean'))),
              bot.storage === null
                ? null
                : h('div', { style: css.row },
                  ...STORAGE_PARTS.filter((part) => Number(bot.storage.categories?.[part] ?? 0) > 0).map((part) =>
                    h('span', { key: part, style: css.fact },
                      h('span', { style: css.factLabel }, t(`storage.${part}`)),
                      h('span', { style: css.value }, formatBytes(bot.storage.categories[part]))))),
              h('span', { style: css.muted }, t('storageHint')),
              h('div', { style: css.row },
                h('label', { style: css.row },
                  h('input', {
                    type: 'checkbox',
                    checked: config?.value?.autoCleanup !== false,
                    disabled: busy,
                    onChange: (event) => void bot.saveConfig({ autoCleanup: event.target.checked }),
                  }),
                  h('span', { style: css.value }, t('autoCleanupLabel'))),
                h('span', { style: css.muted }, t('autoCleanupHint'))),
              h('div', { style: css.row },
                h('span', { style: css.label }, t('keepMessagesLabel')),
                h('input', {
                  style: { ...css.input, flex: '0 1 80px' },
                  type: 'number', min: '1', step: '1', value: draft.keepMessages, disabled: busy,
                  onChange: (event) => setDraft((current) => ({ ...current, keepMessages: event.target.value })),
                }),
                h('span', { style: css.label }, t('keepUpdatesLabel')),
                h('input', {
                  style: { ...css.input, flex: '0 1 80px' },
                  type: 'number', min: '1', step: '1', value: draft.keepUpdates, disabled: busy,
                  onChange: (event) => setDraft((current) => ({ ...current, keepUpdates: event.target.value })),
                }),
                h('button', { style: css.button, disabled: busy, onClick: saveCleanupCounts }, t('saveCleanup')))),

            // ---- allowlist ----
            h('section', { style: css.card },
              h('span', { style: css.heading }, t('allowedTitle')),
              h('span', { style: css.muted }, t('allowedHint')),
              allowed.length === 0
                ? h('div', { style: css.muted }, '—')
                : h('div', { style: css.stack },
                  ...allowed.map((entry) => {
                    const fingerprint = normalizeFingerprint(entry.fingerprint) || String(entry.fingerprint ?? '')
                    return h('div', { key: fingerprint, style: css.row },
                      h('span', { style: css.mono, flex: '1 1 auto', title: fingerprint }, maskFingerprint(fingerprint)),
                      entry.name ? h('span', { style: css.value }, entry.name) : null,
                      h('button', { style: css.button, disabled: busy, onClick: () => removeAllowed(fingerprint) }, t('remove')))
                  })),
              h('div', { style: css.row },
                h('input', {
                  style: { ...css.input, flex: '2 1 260px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' },
                  placeholder: t('fingerprintField'), value: draft.fingerprint, disabled: busy, spellcheck: 'false',
                  onChange: (event) => setDraft((current) => ({ ...current, fingerprint: event.target.value })),
                }),
                h('input', {
                  style: { ...css.input, flex: '1 1 120px' },
                  placeholder: t('nameField'), value: draft.name, disabled: busy,
                  onChange: (event) => setDraft((current) => ({ ...current, name: event.target.value })),
                }),
                h('button', { style: css.button, disabled: busy, onClick: addAllowed }, t('add'))),
              h('span', { style: css.heading }, t('pendingTitle')),
              pending.length === 0
                ? h('div', { style: css.muted }, t('pendingEmpty'))
                : h('div', { style: css.stack },
                  ...pending.map((entry) => h('div', { key: entry.fingerprint, style: css.row },
                    h('span', { style: css.mono, flex: '1 1 auto' }, `${entry.displayName ? `${entry.displayName} · ` : ''}${entry.fingerprint}`),
                    h('button', { style: css.button, disabled: busy, onClick: () => allowPending(entry) }, t('allow')))))),

            // ---- danger zone ----
            h('section', { style: css.card },
              h('span', { style: css.heading }, t('dangerTitle')),
              h('span', { style: css.muted }, t('resetHint')),
              h('div', { style: css.row },
                resetArmed
                  ? h(React.Fragment, null,
                    h('button', {
                      style: css.danger, disabled: busy,
                      onClick: () => { setResetArmed(false); void bot.resetAccount() },
                    }, t('resetConfirm')),
                    h('button', { style: css.button, disabled: busy, onClick: () => setResetArmed(false) }, t('resetCancel')))
                  : h('button', { style: css.danger, disabled: busy, onClick: () => setResetArmed(true) }, t('reset')))),

            // ---- the invite QR, enlarged on demand ----
            qrOpen && typeof status.qr === 'string'
              ? h('div', {
                style: css.overlay, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('qrAlt'),
                onClick: () => setQrOpen(false),
              },
              h('div', { style: { ...css.modal, alignItems: 'center' }, onClick: (event) => event.stopPropagation() },
                h('h3', { style: { ...css.heading, fontSize: '16px', color: 'var(--dsw-alias-label-primary)', margin: 0 } }, t('qrAlt')),
                h('img', {
                  src: qrDataUrl(status.qr), width: 260, height: 260, alt: t('qrAlt'),
                  style: { background: '#fff', borderRadius: '8px', padding: '8px', border: '1px solid var(--dsw-alias-border-l1)' },
                }),
                h('div', { style: { ...css.row, justifyContent: 'flex-end', width: '100%' } },
                  h('button', { style: css.button, onClick: () => setQrOpen(false) }, t('close')))))
              : null,

            // ---- the relay editor: add/remove live account transports ----
            relaysOpen
              ? h('div', {
                style: css.overlay, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('relaysEditTitle'),
                onClick: () => { if (!relayBusy) setRelaysOpen(false) },
              },
              h('div', { style: css.modal, onClick: (event) => event.stopPropagation() },
                h('h3', { style: { ...css.heading, fontSize: '16px', color: 'var(--dsw-alias-label-primary)', margin: 0 } }, t('relaysEditTitle')),
                h('p', { style: { ...css.muted, margin: 0 } }, t('relaysEditHint')),
                activeRelays.length === 0
                  ? h('div', { style: css.muted }, '—')
                  : h('div', { style: css.stack },
                    ...activeRelays.map((address) => {
                      const last = activeRelays.length <= 1
                      return h('div', { key: address, style: { ...css.row, flexWrap: 'nowrap' } },
                        h('span', { style: { ...css.value, flex: '1 1 auto' }, title: address }, relayDomainOf(address)),
                        h('button', {
                          style: css.button,
                          disabled: busy || relayBusy || last,
                          title: last ? t('relayLast') : undefined,
                          onClick: () => removeRelay(address),
                        }, t('remove')))
                    })),
                h('div', { style: css.row },
                  h('input', {
                    style: { ...css.input, flex: '2 1 180px' },
                    spellcheck: 'false', autoComplete: 'off', value: relayInput,
                    placeholder: t('relaysPlaceholder'), disabled: busy || relayBusy,
                    onChange: (event) => { setRelayInput(event.target.value); setRelayError('') },
                    onKeyDown: (event) => {
                      if (event.key !== 'Enter') return
                      event.preventDefault()
                      if (!busy && !relayBusy) addRelay()
                    },
                  }),
                  h('button', {
                    style: css.primary,
                    disabled: busy || relayBusy || relayInput.trim().length === 0,
                    onClick: addRelay,
                  }, t('add'))),
                activeRelays.length === 1 ? h('div', { style: css.muted }, t('relayLast')) : null,
                relayError ? h('div', { style: css.error }, relayError) : null,
                h('div', { style: { ...css.row, justifyContent: 'flex-end' } },
                  h('button', { style: css.button, disabled: relayBusy, onClick: () => setRelaysOpen(false) }, t('close')))))
              : null)
        }

        /** The navigation glyph for this section. */
        function SectionIcon(props) {
          const size = props.size ?? 16
          return h('svg', {
            viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': true,
            fill: 'none', stroke: 'currentColor', strokeWidth: '1.4', strokeLinecap: 'round', strokeLinejoin: 'round',
            style: { display: 'block' },
          },
          h('path', { d: 'M 2.5 3.5 h 11 a 1 1 0 0 1 1 1 v 5 a 1 1 0 0 1 -1 1 H 7 l -3 2.5 V 10.5 H 2.5 a 1 1 0 0 1 -1 -1 v -5 a 1 1 0 0 1 1 -1 z' }))
        }

        /** The first-run choice, shown while the main view is blank. */
        function Onboarding(props) {
          const bot = useBot(ctx, baseT)
          const t = bot.t
          const complete = typeof props.complete === 'function' ? props.complete : () => {}
          const setupDone = bot.config?.value?.setupDone === true
          React.useEffect(() => {
            if (setupDone) complete()
          }, [setupDone, complete])
          React.useEffect(() => {
            const onKey = (event) => { if (event.key === 'Escape') complete() }
            window.addEventListener('keydown', onKey)
            return () => window.removeEventListener('keydown', onKey)
          }, [complete])

          const choose = (mode) => {
            void bot.saveConfig({ accountMode: mode, setupDone: true }).then((ok) => { if (ok) complete() })
          }

          if (setupDone) return null
          return h('div', { style: css.overlay, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('onboardingTitle') },
            h('div', { style: css.modal },
              h('h3', { style: { ...css.heading, fontSize: '16px', color: 'var(--dsw-alias-label-primary)' } }, t('onboardingTitle')),
              h('p', { style: css.muted, margin: 0 }, t('onboardingBody')),
              bot.error ? h('div', { style: css.error }, bot.error) : null,
              h('button', { style: css.choice, disabled: bot.busy, onClick: () => choose('relay') },
                h('span', { style: css.choiceTitle }, t('chooseRelay')),
                h('span', { style: css.muted }, t('chooseRelayDesc'))),
              h('button', { style: css.choice, disabled: bot.busy, onClick: () => choose('manual') },
                h('span', { style: css.choiceTitle }, t('chooseManual')),
                h('span', { style: css.muted }, t('chooseManualDesc'))),
              h('div', { style: css.row, justifyContent: 'flex-end' },
                h('button', { style: css.button, disabled: bot.busy, onClick: complete }, t('later')))))
        }

        /* ---- origin tint: colour a user bubble by where its prompt came from ---- */

        /** Classify a durable user prompt by its source — the same rule the snapshot uses. */
        function originOf(source) {
          if (source === null || typeof source !== 'object' || source.kind !== 'user') return null
          const rpcId = typeof source.rpcId === 'string' ? source.rpcId : ''
          if (rpcId.startsWith('deltachat:')) return rpcId.includes(':xdc:') ? 'app' : 'chat'
          return 'web'
        }

        /**
         * Chain entry before a user bubble: mark its row with the origin, and
         * let the stylesheet below tint `[data-message-bubble]`.
         */
        function OriginMark(props) {
          const matched = props.matched
          const ref = React.useRef(null)
          React.useEffect(() => {
            const el = ref.current
            if (el === null) return undefined
            let row = el.parentElement
            while (row !== null && row.querySelector('[data-message-bubble]') === null) row = row.parentElement
            if (row === null) return undefined
            row.setAttribute('data-dsh-dc-origin', matched)
            return () => { row.removeAttribute('data-dsh-dc-origin') }
          }, [matched])
          return h('span', { ref, hidden: true, 'aria-hidden': 'true' })
        }

        ctx.slots.inject('conversation.chat.user.before', () => ctx.slots.register({
          name: 'conversation.chat.user.before',
          select: (owner) => originOf(owner && owner.source) ?? null,
        }, OriginMark))

        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-deltachat-origin', '')
          style.textContent = [
            // Web prompts keep the default bubble; mini-app = blue, Delta Chat = light green.
            '[data-dsh-dc-origin="app"] [data-message-bubble]{background-color:color-mix(in srgb,#3b82f6 26%,var(--dsw-specific-bubble))}',
            '[data-dsh-dc-origin="chat"] [data-message-bubble]{background-color:color-mix(in srgb,#22c55e 28%,var(--dsw-specific-bubble))}',
          ].join('\n')
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'dsh-deltachat: origin tints')

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'deltachat',
          order: 30,
          label: () => baseT('nav'),
        }, Section))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'deltachat',
          order: 30,
          label: () => baseT('nav'),
        }, SectionIcon))

        ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
          name: 'settings.onboarding',
          id: 'deltachat-setup',
          order: 10,
          label: () => baseT('nav'),
        }, Onboarding))
      },
    }
  },
})
