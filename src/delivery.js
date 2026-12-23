/**
 * Per-chat display preferences for the three kinds of bot output.
 *
 * Answer text has always had a `delivery` preference; notices and files are
 * independent so a chat can, for example, keep answers in the mini-app while
 * still receiving files in Delta Chat. Values are `'both'`, `'app'` or
 * `'chat'`; preferences saved before this split get the defaults here.
 */

/** Files up to this size may be downloaded/forwarded from the mini-app. */
export const FILE_APP_MAX_BYTES = 5 * 1024 * 1024

export const DELIVERY_MODES = ['both', 'app', 'chat']

/** @returns a valid delivery mode, or the supplied fallback. */
export function deliveryMode(value, fallback = 'both') {
  return DELIVERY_MODES.includes(value) ? value : fallback
}

/** @returns the complete delivery preferences of a chat. */
export function preferencesOf(store, chatId) {
  const pref = store?.webxdcPref?.(chatId) ?? {}
  return {
    answer: deliveryMode(pref.delivery, 'both'),
    notify: deliveryMode(pref.notifyDelivery, 'chat'),
    file: deliveryMode(pref.fileDelivery, 'chat'),
    progress: pref.showProgress !== false,
  }
}

/** @returns whether a mode includes the given `'app'` or `'chat'` channel. */
export function goesTo(mode, channel) {
  return mode === 'both' || mode === channel
}
