/**
 * Session controls from a chat: model, reasoning effort, access mode and
 * context use, picked from numbered lists.
 */
import { defaultModelOf, effortChoices, effortName, findModel, modelName, pickedSelection, sessionModelOf } from './models.js'
import { controllerOf, currentPermission, permissionOptions, setPermission } from './sessions.js'

/** @returns `n` as a 1-based list index into `items`, or undefined. */
export function pick(items, value) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 1 && number <= items.length ? items[number - 1] : undefined
}

/** The chat's session id, or undefined. */
export function sessionOf(bridge, chatId) {
  const id = bridge.store().chat(chatId)?.sessionId
  return typeof id === 'string' ? id : undefined
}

/** The chat session's live agent when it is loaded, or undefined. */
export function liveAgent(bridge, chatId) {
  const sessionId = sessionOf(bridge, chatId)
  return sessionId === undefined ? undefined : bridge.ctx.get('agents')?.get(sessionId)
}

/** @returns a compact token count, such as 1M or 12.3k. */
function formatTokens(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '?'
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`
  if (value >= 1000) return `${Math.round(value / 100) / 10}k`
  return String(value)
}

/** @returns context use, such as "16.8k of 1M" or "16.8k used". */
function contextLabel({ used, windowSize }) {
  if (used === undefined) return windowSize === undefined ? '未知' : `窗口 ${formatTokens(windowSize)}`
  return windowSize === undefined ? `已用 ${formatTokens(used)}` : `${formatTokens(used)} / ${formatTokens(windowSize)}`
}

/** Model, effort and access mode of a chat's session. */
async function controls(bridge, chatId) {
  const catalog = await bridge.modelCatalog.load()
  const sessionId = sessionOf(bridge, chatId)
  const current = await sessionModelOf(bridge.ctx, sessionId) ?? defaultModelOf(bridge.ctx)
  const agent = liveAgent(bridge, chatId)
  const mode = currentPermission(bridge.ctx, agent)
  const modeName = permissionOptions(bridge.ctx).find((option) => option.value === mode)?.name ?? mode ?? '?'
  return { catalog, current, mode, modeName }
}

/** Context window and last request size of a chat's session. */
async function contextUse(bridge, chatId, current) {
  let windowSize
  try {
    const llm = bridge.ctx.get('llm')
    const resolve = llm?.resolveModelInfo ?? llm?.resolveModel
    const info = current === undefined || resolve === undefined ? undefined : await resolve.call(llm, current.provider, current.model)
    windowSize = info?.context?.contextWindow
  } catch {
    // Unknown.
  }
  if (windowSize === undefined) {
    const catalog = await bridge.modelCatalog.load()
    windowSize = findModel(catalog, current)?.model?.contextWindow
  }
  let used
  const sessionId = sessionOf(bridge, chatId)
  if (sessionId !== undefined) {
    try {
      const events = (await bridge.ctx.get('sessionQuery')?.readSurface(sessionId))?.events ?? []
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const usage = events[index]?.type === 'assistant/message' ? (events[index].data?.usage ?? events[index].data?.message?.usage) : undefined
        if (usage === undefined) continue
        used = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
        break
      }
    } catch {
      // Unknown.
    }
  }
  return { windowSize, used }
}

/** Apply a model selection the way the Web picker does, and remember it for /new. */
async function selectModel(bridge, chatId, selection) {
  const store = bridge.store()
  store.data.picks[String(chatId)] = selection
  await store.save()
  const agent = await bridge.ensureAgent(chatId, { claim: true })
  const controller = controllerOf(bridge.ctx)
  if (typeof controller?.selectModel === 'function') {
    await controller.selectModel({ sessionId: agent.session?.id ?? agent.id, ...selection })
    return
  }
  agent.model.select(selection)
}

/** Handlers of the control commands, merged into the command table. */
export const CONTROL_HANDLERS = {
  async menu(bridge, { chatId }) {
    const { catalog, current, modeName } = await controls(bridge, chatId)
    const context = await contextUse(bridge, chatId, current)
    await bridge.notice(chatId, [
      '会话控制：',
      `🤖 模型：${modelName(catalog, current)} — /model`,
      `🧠 推理强度：${effortName(catalog, current, '默认')} — /effort`,
      `🛡 访问模式：${modeName} — /mode`,
      `📚 上下文：${contextLabel(context)} — /context`,
    ].join('\n'))
  },

  async model(bridge, { chatId }, args) {
    const { catalog, current } = await controls(bridge, chatId)
    if (catalog === undefined || catalog.groups.length === 0) {
      await bridge.notice(chatId, '当前没有可用模型。')
      return
    }
    const [first, second] = args.split(/\s+/u).filter(Boolean)
    if (first === undefined) {
      await bridge.notice(chatId, [
        `当前模型：${modelName(catalog, current)}`,
        '',
        ...catalog.groups.map((group, index) => `${index + 1}. ${group.name ?? group.id} (${group.models.length})${group.id === current?.provider ? ' ✅' : ''}`),
        ...(catalog.failures.length > 0 ? ['', `不可用：${catalog.failures.map((failure) => failure.name ?? failure.id).join(', ')}`] : []),
        '',
        '/model <编号> 列出 provider <编号> 的模型。',
      ].join('\n'))
      return
    }
    const group = pick(catalog.groups, first)
    if (group === undefined) {
      await bridge.notice(chatId, `没有 provider ${first}；/model 列出它们。`)
      return
    }
    if (second === undefined) {
      await bridge.notice(chatId, [
        `${group.name ?? group.id}：`,
        ...group.models.map((model, index) => `${index + 1}. ${model.name ?? model.id}${group.id === current?.provider && model.id === current?.model ? ' ✅' : ''}`),
        '',
        `/model ${first} <编号> 把本聊天的会话切换到模型 <编号>。`,
      ].join('\n'))
      return
    }
    const model = pick(group.models, second)
    if (model === undefined) {
      await bridge.notice(chatId, `没有模型 ${second}；/model ${first} 列出它们。`)
      return
    }
    await selectModel(bridge, chatId, pickedSelection(current, group.id, model))
    await bridge.notice(chatId, `🤖 模型：${model.name ?? model.id}`)
  },

  async effort(bridge, { chatId }, args) {
    const { catalog, current } = await controls(bridge, chatId)
    const model = findModel(catalog, current)?.model
    const choices = effortChoices(model, 'Default')
    if (choices.length === 0) {
      await bridge.notice(chatId, '该模型没有推理强度设置。')
      return
    }
    const effective = current?.reasoningEffort ?? model?.reasoning?.defaultEffort
    if (args.length === 0) {
      await bridge.notice(chatId, [
        '推理强度：',
        ...choices.map((choice, index) => `${index + 1}. ${choice.name}${choice.id === effective ? ' ✅' : ''}`),
        '',
        '/effort <编号> 选择一个。',
      ].join('\n'))
      return
    }
    const choice = pick(choices, args.split(/\s+/u)[0])
    if (choice === undefined || current === undefined) {
      await bridge.notice(chatId, `没有强度 ${args}；/effort 列出它们。`)
      return
    }
    await selectModel(bridge, chatId, { provider: current.provider, model: current.model, ...(choice.id === undefined ? {} : { reasoningEffort: choice.id }) })
    await bridge.notice(chatId, `🧠 推理强度：${choice.name}`)
  },

  async mode(bridge, { chatId }, args) {
    const options = permissionOptions(bridge.ctx)
    const { mode } = await controls(bridge, chatId)
    if (args.length === 0) {
      await bridge.notice(chatId, [
        '本会话的访问模式：',
        ...options.map((option, index) => `${index + 1}. ${option.name}${option.value === mode ? ' ✅' : ''}`),
        '',
        '/mode <编号> 选择一个。',
      ].join('\n'))
      return
    }
    const option = pick(options, args.split(/\s+/u)[0])
    if (option === undefined) {
      await bridge.notice(chatId, `没有模式 ${args}；/mode 列出它们。`)
      return
    }
    setPermission(bridge.ctx, await bridge.ensureAgent(chatId, { claim: true }), option.value)
    await bridge.notice(chatId, `🛡 访问模式：${option.name}`)
  },

  async context(bridge, { chatId }) {
    const { catalog, current, modeName } = await controls(bridge, chatId)
    const context = await contextUse(bridge, chatId, current)
    await bridge.notice(chatId, [
      '上下文：',
      `模型：${modelName(catalog, current)}${current === undefined ? '' : ` (${current.provider}/${current.model})`}`,
      `窗口：${formatTokens(context.windowSize)}`,
      `上次请求：${context.used === undefined ? '未知' : formatTokens(context.used)}`,
      `推理强度：${effortName(catalog, current, '默认')}`,
      `访问模式：${modeName}`,
    ].join('\n'))
  },

}

/**
 * Everything the mini-app's control chips and pickers show: the session's
 * current model, effort and access mode, the lists to pick from and the
 * context use. Plain JSON so it can ride in the snapshot.
 * @param bridge - command bridge.
 * @param chatId - chat id.
 * @returns the snapshot's `controls` block.
 */
export async function controlFacts(bridge, chatId) {
  const { catalog, current, mode, modeName } = await controls(bridge, chatId)
  const context = await contextUse(bridge, chatId, current)
  const model = findModel(catalog, current)?.model
  return {
    model: current === undefined ? null : { provider: current.provider, model: current.model, name: modelName(catalog, current) },
    effort: { id: current?.reasoningEffort ?? model?.reasoning?.defaultEffort ?? null, name: effortName(catalog, current, '默认') },
    efforts: effortChoices(model, '默认').map((choice) => ({ id: choice.id ?? null, name: choice.name })),
    mode: { value: mode ?? null, name: modeName },
    modes: permissionOptions(bridge.ctx).map((option) => ({ value: option.value, name: option.name ?? option.value })),
    context: { windowSize: context.windowSize ?? null, used: context.used ?? null },
    providers: (catalog?.groups ?? []).map((group) => ({
      id: group.id,
      name: group.name ?? group.id,
      models: (Array.isArray(group.models) ? group.models : []).map((entry) => ({ id: entry.id, name: entry.name ?? entry.id })),
    })),
    failures: (catalog?.failures ?? []).map((failure) => failure.name ?? failure.id),
  }
}

/**
 * Apply a control picked in the mini-app, with the same rules as `/model`,
 * `/effort` and `/mode`.
 * @param bridge - command bridge.
 * @param chatId - chat id.
 * @param action - `{ key: 'model', provider, model }`, `{ key: 'effort', effort }`
 *   (a null effort is the provider default) or `{ key: 'mode', value }`.
 */
export async function applyControl(bridge, chatId, action) {
  const { catalog, current } = await controls(bridge, chatId)
  if (action.key === 'model') {
    const group = (catalog?.groups ?? []).find((entry) => entry.id === action.provider)
    const model = group?.models?.find((entry) => entry.id === action.model)
    if (group === undefined || model === undefined) throw new Error(`未知模型 ${action.provider}/${action.model}`)
    await selectModel(bridge, chatId, pickedSelection(current, group.id, model))
    return
  }
  if (action.key === 'effort') {
    if (current === undefined) throw new Error('会话还没有模型')
    const model = findModel(catalog, current)?.model
    const choice = effortChoices(model, '默认').find((entry) => (entry.id ?? null) === (action.effort ?? null))
    if (choice === undefined) throw new Error(`未知推理强度 ${action.effort}`)
    await selectModel(bridge, chatId, { provider: current.provider, model: current.model, ...(choice.id === undefined ? {} : { reasoningEffort: choice.id }) })
    return
  }
  if (action.key === 'mode') {
    const option = permissionOptions(bridge.ctx).find((entry) => entry.value === action.value)
    if (option === undefined) throw new Error(`未知访问模式 ${action.value}`)
    setPermission(bridge.ctx, await bridge.ensureAgent(chatId, { claim: true }), option.value)
    return
  }
  throw new Error(`未知控制项 ${action.key}`)
}
