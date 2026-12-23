/**
 * The optional usage trailer of an answer: the tokens a turn used and what it
 * cost. Both numbers come from the `tokenCost` session projection that the
 * separate `@local/dsh-token-cost` plugin registers (its Client half draws the
 * same pill in the composer dock), so this file only formats a value it reads
 * and never prices anything itself.
 *
 * The formatting mirrors that plugin's Client half — `999`, `12.3k`, `1.9M`,
 * `≈ ¥0.1494` — so the chat shows what the Web UI shows.
 */

/**
 * Compact token count: 999, 12.3k, 1.9M.
 * @param value - token count.
 * @returns display text.
 */
export function formatTokens(value) {
  if (!(value > 0)) return '0'
  const scaled = (candidate) => {
    if (candidate >= 100) return String(Math.round(candidate))
    return (Math.round(candidate * 10) / 10).toFixed(1).replace(/\.0$/u, '')
  }
  if (value < 1_000) return String(Math.round(value))
  if (value < 1_000_000) return `${scaled(value / 1_000)}k`
  return `${scaled(value / 1_000_000)}M`
}

/**
 * Decimal places that keep a small amount readable.
 * @param amount - amount in the display currency.
 * @returns digit count.
 */
function decimalsOf(amount) {
  if (amount >= 100) return 2
  if (amount >= 1) return 3
  if (amount >= 0.01) return 4
  if (amount >= 0.0001) return 5
  return 6
}

/**
 * An estimated amount with its currency symbol: `≈ ¥0.1494`.
 * @param amount - amount in the display currency.
 * @param currency - `CNY` or `USD`.
 * @returns display text.
 */
export function formatMoney(amount, currency) {
  const symbol = currency === 'USD' ? '$' : '¥'
  if (!(amount > 0)) return `≈ ${symbol}0`
  const [whole, fraction = ''] = amount.toFixed(decimalsOf(amount)).split('.')
  const trimmed = fraction.replace(/0+$/u, '')
  return `≈ ${symbol}${whole}.${trimmed.padEnd(2, '0')}`
}

/** Read the token/cost projection entry of one turn. */
function readUsage(ctx, session, turn) {
  const projections = typeof ctx?.get === 'function' ? ctx.get('sessionProjections') : undefined
  if (projections === undefined || projections === null) return undefined
  let value
  try {
    // DSH 0.3 renamed the hot read to `getProjections`; older releases expose
    // the same read as `snapshot`.
    const read = typeof projections.getProjections === 'function'
      ? projections.getProjections.bind(projections)
      : typeof projections.snapshot === 'function' ? projections.snapshot.bind(projections) : undefined
    if (read === undefined) return undefined
    value = read(session, ['tokenCost'])?.values?.tokenCost
  } catch {
    // Another plugin's projection: a failed read is not this turn's failure.
    return undefined
  }
  const entry = Array.isArray(value?.turns) ? value.turns.find((item) => item?.turn === turn) : undefined
  if (entry === undefined) return undefined
  const tokens = typeof entry.tokens === 'number' && Number.isFinite(entry.tokens) ? entry.tokens : 0
  const amount = typeof entry.amount === 'number' && Number.isFinite(entry.amount) ? entry.amount : 0
  if (tokens <= 0 && amount <= 0) return undefined
  return { tokens, amount, currency: value.currency }
}

/**
 * One turn's usage in the forms used by the two surfaces.
 * @returns `{ label: '12.3k · ¥0.0021', line: '用量 12.3k tok · 本轮消费 ≈ ¥0.0021' }`
 *   or undefined when there is nothing to show.
 */
export function usageSummary(ctx, session, turn) {
  const value = readUsage(ctx, session, turn)
  if (value === undefined) return undefined
  const tokenText = formatTokens(value.tokens)
  const amountText = formatMoney(value.amount, value.currency)
  const costText = amountText.replace(/^≈\s*/u, '')
  return {
    tokens: value.tokens,
    amount: value.amount,
    currency: value.currency,
    tokenText,
    costText,
    label: `${tokenText} · ${costText}`,
    line: `用量 ${tokenText} tok · 本轮消费 ${amountText}`,
  }
}

/**
 * The trailer of one finished turn, or undefined when there is nothing to say:
 * no `tokenCost` projection (the plugin is not installed), no entry for this
 * turn, or a turn that spent nothing.
 * @param ctx - Host plugin context.
 * @param session - the live Session the turn ran in.
 * @param turn - the turn number.
 * @returns one line, e.g. `用量 12.3k tok · 本轮消费 ≈ ¥0.0021`.
 */
export function usageLine(ctx, session, turn) {
  return usageSummary(ctx, session, turn)?.line
}
