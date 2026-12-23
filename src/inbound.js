/**
 * Turn one incoming Delta Chat message into a DSH prompt: the sender line,
 * what it quotes, its text, and its file as an attachment (pictures as
 * images, recordings transcribed).
 */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { MAX_FILE_BYTES } from './constants.js'
import { senderLine } from './identity.js'
import { clip } from './text.js'
import { transcribe, transcriptNote } from './voice.js'

/** Longest quoted text passed to the agent. */
const QUOTE_LIMIT = 2000
/** Longest text of a message sent on someone's behalf passed to the agent. */
const SENT_TEXT_LIMIT = 8000
/** Image types the DSH attachment store takes as pictures. */
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

/**
 * Describe what a message quotes.
 * @param quote - `msg.quote`.
 * @param context - `{ quotedOwn, sentRecord }`: whether the quoted message is
 *   the bot's own and the send record it belongs to.
 * @returns a context block, or undefined.
 */
export function describeQuote(quote, { quotedOwn, sentRecord } = {}) {
  if (quote === null || quote === undefined) return undefined
  const text = clip(quote.text ?? '', QUOTE_LIMIT)
  if (quote.kind !== 'WithMessage') return `[Quoting:]\n${text}`
  if (quotedOwn) {
    if (sentRecord !== undefined) {
      const by = sentRecord.job ? `job "${sentRecord.job}"` : sentRecord.fromSession ? `session ${sentRecord.fromSession}` : sentRecord.label || 'another sender'
      const full = typeof sentRecord.text === 'string' && sentRecord.text.length > 0 ? clip(sentRecord.text, SENT_TEXT_LIMIT) : text
      return `[Replying to a message ${by} sent here:]\n${full}`
    }
    return `[Replying to your earlier message:]\n${text}`
  }
  const author = quote.overrideSenderName || quote.authorDisplayName || 'someone'
  return `[Replying to ${author}:]\n${text}`
}

/** Delta Chat view types that carry speech. */
const SPOKEN = { Voice: 'voice message', Audio: 'audio file' }

/**
 * Build the prompt for one message.
 * @param msg - Delta Chat message (`getMessage`).
 * @param options - `{ sender, chatId, quotedOwn, sentRecord, attachments, voice, signal, warn }`:
 *   `sender` is `{ name, fingerprint, displayName }`; `attachments` the DSH
 *   attachment store; `voice` `{ mode, language, command, ffmpeg, speech }`.
 * @returns `{ text, attachments }`.
 */
export async function composePrompt(msg, options) {
  const { sender, chatId, attachments: store, voice, signal, warn } = options
  const lines = [senderLine({ ...sender, chatId, messageId: msg.id })]
  if (msg.isForwarded) lines.push('[Forwarded message]')
  const quote = describeQuote(msg.quote, options)
  if (quote !== undefined) lines.push(quote)
  const blocks = []
  if (typeof msg.file === 'string' && msg.file.length > 0) {
    const name = msg.fileName || basename(msg.file)
    const size = msg.fileBytes ?? (await stat(msg.file).catch(() => undefined))?.size ?? 0
    const spoken = SPOKEN[msg.viewType]
    if (spoken !== undefined && voice.mode !== 'off') {
      const media = { kind: spoken, name, seconds: msg.duration > 0 ? Math.round(msg.duration / 1000) : undefined }
      try {
        const result = await transcribe({ ...voice, path: msg.file, signal })
        lines.push(transcriptNote(media, { ...result, path: msg.file }))
      } catch (error) {
        lines.push(transcriptNote(media, { path: msg.file, error: error?.message ?? String(error) }))
      }
    } else if (size > MAX_FILE_BYTES) {
      lines.push(`[File "${name}" (${size} bytes) is too large to attach; it is saved at ${msg.file}]`)
    } else {
      lines.push(`[${msg.viewType === 'Image' || msg.viewType === 'Gif' || msg.viewType === 'Sticker' ? 'Picture' : 'File'} "${name}", saved at ${msg.file}]`)
    }
    if (size <= MAX_FILE_BYTES && store !== undefined) {
      try {
        const data = await readFile(msg.file)
        const mediaType = String(msg.fileMime ?? '').toLowerCase()
        let block
        if (IMAGE_TYPES.has(mediaType)) {
          try {
            block = { type: 'image', attachment: await store.saveImage({ data, mediaType, name }) }
          } catch (error) {
            warn?.(`${name} kept as a file, not an image: ${error?.message ?? error}`)
          }
        }
        block ??= { type: 'file', attachment: await store.saveFile({ data, name }) }
        blocks.push(block)
      } catch (error) {
        warn?.(`${name} not attached: ${error?.message ?? error}`)
      }
    }
  }
  const body = String(msg.text ?? '').trim()
  if (body.length > 0) lines.push(body)
  return { text: lines.join('\n'), attachments: blocks }
}

/**
 * Build the prompt of an attachment uploaded from the mini-app: an image, a
 * voice recording or a generic file. Its bytes arrive base64-encoded inside
 * one or more webxdc updates.
 * @param upload - `{ kind, name, mime, data, seconds?, text? }`.
 * @param options - `{ attachments, voice, signal, warn }` (like composePrompt's).
 * @returns `{ text, attachments }`.
 */
export async function composeUpload(upload, options) {
  const { attachments: store, voice, signal, warn } = options
  const kind = upload?.kind === 'voice' ? 'voice' : upload?.kind === 'image' ? 'image' : upload?.kind === 'file' ? 'file' : undefined
  if (kind === undefined) throw new Error(`unsupported upload kind ${upload?.kind}`)
  const data = Buffer.from(String(upload?.data ?? ''), 'base64')
  if (data.length === 0) throw new Error('the upload is empty')
  if (kind === 'file' && data.length > MAX_FILE_BYTES) throw new Error('the uploaded file is too large')
  const name = String(upload.name ?? '').trim() || (kind === 'image' ? 'image.jpg' : kind === 'voice' ? 'voice.webm' : 'file')
  const mime = String(upload.mime ?? '').toLowerCase()
  const lines = []
  const blocks = []

  if (kind === 'voice') {
    const seconds = Number.isFinite(upload.seconds) ? Math.round(upload.seconds) : undefined
    const media = { kind: 'voice message', name, ...(seconds === undefined ? {} : { seconds }) }
    const dir = await mkdtemp(join(tmpdir(), 'dsh-xdc-'))
    const file = join(dir, basename(name))
    await writeFile(file, data)
    try {
      if (voice.mode === 'off') {
        lines.push(`[Voice message "${name}" from the DSH mini-app${seconds === undefined ? '' : `, ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`}; the file is attached]`)
      } else {
        try {
          const result = await transcribe({ ...voice, path: file, signal })
          lines.push(transcriptNote(media, { ...result }))
        } catch (error) {
          lines.push(transcriptNote(media, { error: error?.message ?? String(error) }))
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
    if (store !== undefined) blocks.push({ type: 'file', attachment: await store.saveFile({ data, name }) })
  } else if (kind === 'image') {
    lines.push(`[Picture "${name}" from the DSH mini-app]`)
    if (store !== undefined) {
      let block
      if (IMAGE_TYPES.has(mime)) {
        try {
          block = { type: 'image', attachment: await store.saveImage({ data, mediaType: mime, name }) }
        } catch (error) {
          warn?.(`${name} kept as a file, not an image: ${error?.message ?? error}`)
        }
      }
      block ??= { type: 'file', attachment: await store.saveFile({ data, name }) }
      blocks.push(block)
    }
  } else {
    lines.push(`[File "${name}" from the DSH mini-app]`)
    if (store !== undefined) blocks.push({ type: 'file', attachment: await store.saveFile({ data, name }) })
  }
  const caption = String(upload.text ?? '').trim()
  if (caption.length > 0) lines.push(caption)
  return { text: lines.join('\n'), attachments: blocks }
}

/**
 * Turn several mini-app uploads into one prompt. The uploads are already in
 * the order the user staged them, so their text lines and attachment blocks
 * are emitted in that same order. A caption belongs to the whole batch and is
 * appended once, after the per-image labels.
 * @param uploads - ordered upload objects from the mini-app.
 * @param options - the same options as {@link composeUpload}.
 * @param caption - text typed when the batch was sent.
 * @returns `{ text, attachments }` for one DSH user message.
 */
export async function composeUploadBatch(uploads, options, caption = '') {
  if (!Array.isArray(uploads) || uploads.length === 0) throw new Error('the upload batch is empty')
  const imageTotal = uploads.reduce((count, upload) => count + (upload?.kind === 'image' ? 1 : 0), 0)
  const fileTotal = uploads.reduce((count, upload) => count + (upload?.kind === 'file' ? 1 : 0), 0)
  let imageIndex = 0
  let fileIndex = 0
  const lines = []
  const blocks = []
  for (const upload of uploads) {
    const { text: _discardCaption, ...part } = upload ?? {}
    const composed = await composeUpload(part, options)
    let text = composed.text
    if (upload?.kind === 'image') {
      imageIndex += 1
      if (text.startsWith('[Picture "')) text = `[Picture ${imageIndex}/${imageTotal} ${text.slice('[Picture '.length)}`
    } else if (upload?.kind === 'file') {
      fileIndex += 1
      if (text.startsWith('[File "')) text = `[File ${fileIndex}/${fileTotal} ${text.slice('[File '.length)}`
    }
    if (text.length > 0) lines.push(text)
    blocks.push(...composed.attachments)
  }
  const body = String(caption ?? '').trim()
  if (body.length > 0) lines.push(body)
  return { text: lines.join('\n'), attachments: blocks }
}
