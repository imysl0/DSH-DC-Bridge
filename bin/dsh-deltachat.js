#!/usr/bin/env node
/**
 * Talk to the running DSH Delta Chat bot from a shell: send messages, show
 * its invite link, join someone's invite, list chats, allow a contact.
 *
 * Requests go through the plugin's file spool under $DSH_HOME/deltachat, so
 * no network access to DSH is needed, and a send waits there while DSH is
 * not running.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { dataDir } from '../src/constants.js'
import { enqueue, waitForResult, withdraw } from '../src/spool.js'

const usage = `用法：dsh-deltachat <命令> [选项]

命令：
  send --chat <id> [--file <路径>]... [--reply-to <消息>] [--job <名字>] [文本...]
        把文本（来自参数；没有参数时来自 stdin）和文件发进一个聊天。
        这条消息也会记进该聊天绑定的会话。
  react --chat <id> --reply-to <消息> <表情>
        给一条消息加反应（空表情表示移除反应）。
  invite
        打印机器人的邀请链接；二维码在 ${join('$DSH_HOME', 'deltachat', 'invite.svg')}。
  join <邀请链接>
        加入别人的邀请链接（对方的密钥必须在 allowedUsers 里）。
  allow <指纹> [--name <标签>]
        把密钥加入 allowedUsers（写入 profile 的配置）。
  chats
        列出绑定到会话的聊天。
  status
        显示机器人状态、中继和被忽略的联系人。
  webxdc-push --chat <id> --msg <消息id>
        把一个 webxdc 实例注册到聊天并立即推送一份状态快照（调试用）。
  reset
        删除本机的 Delta Chat 账号并重建：地址和密钥会改变，
        聊天绑定清除，允许列表保留，手机需要重新扫描邀请。

选项：
  --timeout <秒>   等待机器人的时长（默认 30）
  --no-wait        排队发送并立即返回

退出码：0 成功，1 失败，2 参数错误，3 机器人未在时限内响应。`

function fail(message, code = 2) {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

let parsed
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      chat: { type: 'string', short: 'c' },
      msg: { type: 'string' },
      file: { type: 'string', short: 'f', multiple: true },
      'reply-to': { type: 'string' },
      job: { type: 'string', short: 'j' },
      'from-session': { type: 'string' },
      name: { type: 'string' },
      timeout: { type: 'string' },
      'no-wait': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
} catch (error) {
  fail(`${error.message}\n\n${usage}`)
}
const { values, positionals } = parsed
const [command, ...rest] = positionals
if (values.help || command === undefined) {
  process.stdout.write(`${usage}\n`)
  process.exit(values.help ? 0 : 2)
}
const timeoutMs = Math.max(1, Number(values.timeout ?? 30)) * 1000

function readStdin() {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

let request
if (command === 'send' || command === 'react') {
  if (values.chat === undefined || !/^\d+$/u.test(values.chat.trim())) fail('--chat 需要数字聊天 id（在聊天里发 /id 可以看到）。')
  const sessionId = values['from-session'] ?? process.env.DSH_SESSION_ID
  const from = {
    ...(values.job ? { job: values.job } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(!values.job && !sessionId ? { label: 'dsh-deltachat' } : {}),
  }
  if (command === 'react') {
    if (values['reply-to'] === undefined) fail('react 需要 --reply-to <消息 id>。')
    request = { op: 'send', to: values.chat.trim(), replyTo: values['reply-to'], reaction: rest.join(' '), from }
  } else {
    const text = rest.length > 0 ? rest.join(' ') : (values.file?.length ? '' : readStdin())
    request = {
      op: 'send',
      to: values.chat.trim(),
      text,
      files: (values.file ?? []).map((path) => resolve(path)),
      ...(values['reply-to'] === undefined ? {} : { replyTo: values['reply-to'] }),
      from,
    }
  }
} else if (command === 'webxdc-push') {
  if (values.chat === undefined || !/^\d+$/u.test(values.chat.trim())) fail('--chat 需要数字聊天 id。')
  if (values.msg === undefined || !/^\d+$/u.test(values.msg.trim())) fail('--msg 需要数字实例消息 id。')
  request = { op: 'webxdc-push', chat: values.chat.trim(), msg: values.msg.trim() }
} else if (command === 'invite' || command === 'chats' || command === 'status' || command === 'reset') {
  request = { op: command === 'reset' ? 'reset-account' : command }
} else if (command === 'join') {
  if (rest.length !== 1) fail('join 需要一个邀请链接。')
  request = { op: 'join', link: rest[0] }
} else if (command === 'allow') {
  if (rest.length !== 1) fail('allow 需要一个指纹（含空格时请加引号）。')
  request = { op: 'allow', fingerprint: rest[0], name: values.name ?? '' }
} else {
  fail(`未知命令 ${command}。\n\n${usage}`)
}

const id = await enqueue(request)
if (values['no-wait'] && request.op === 'send') {
  process.stdout.write(`已排队 ${id}\n`)
  process.exit(0)
}
const result = await waitForResult(id, timeoutMs)
if (result === undefined) {
  // Only sends keep waiting for the bot; other requests are withdrawn.
  if (request.op !== 'send') await withdraw(id)
  let state = ''
  try {
    const status = JSON.parse(readFileSync(join(dataDir(), 'status.json'), 'utf8'))
    state = `（最近状态：${status.state}${status.detail ? `，${status.detail}` : ''}）`
  } catch {
    // No status yet.
  }
  process.stderr.write(`机器人在时限内没有响应${state}。${request.op === 'send' ? '消息会留在队列里，等机器人运行时发出。' : ''}\n`)
  process.exit(3)
}
if (!result.ok) {
  process.stderr.write(`${result.error}\n`)
  process.exit(1)
}
if (command === 'invite') process.stdout.write(`${result.result.link}\n二维码：${result.result.svgPath}\n`)
else process.stdout.write(`${JSON.stringify(result.result, null, 2)}\n`)
