/** Voice messages and audio files: decoding and transcription. */
import { spawn } from 'node:child_process'

/**
 * Wrap raw 16 kHz mono 16-bit PCM in the canonical 44-byte WAV header that
 * DSH speech providers accept.
 * @param pcm - little-endian samples.
 * @returns WAV bytes.
 */
export function pcmToWave(pcm) {
  const data = pcm.length % 2 === 0 ? pcm : pcm.subarray(0, pcm.length - 1)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

/**
 * Run one program and collect its output.
 * @param argv - program and arguments; no shell is involved.
 * @param signal - cancellation.
 * @param timeoutMs - upper bound for the run.
 * @returns stdout bytes; rejects with stderr on a non-zero exit.
 */
export function runProgram(argv, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    const child = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    const err = []
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value)
    }
    const abort = () => {
      child.kill('SIGKILL')
      finish(new Error(`${argv[0]} was cancelled`))
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(new Error(`${argv[0]} took longer than ${Math.round(timeoutMs / 1000)} s`))
    }, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => finish(new Error(`${argv[0]} could not start: ${error.message}`)))
    child.on('close', (code) => {
      if (code === 0) finish(undefined, Buffer.concat(out))
      else finish(new Error(`${argv[0]} exited with ${code}: ${Buffer.concat(err).toString('utf8').trim().slice(-400)}`))
    })
  })
}

/**
 * Make sure the selected speech provider can transcribe. SenseVoice rejects
 * transcription while its model is unprepared, so this starts the Host-owned
 * preparation and waits for readiness. A service without preparation support
 * (older builds, or a provider that needs none) passes straight through.
 * @param speech - the speech-to-text service.
 * @param signal - caller cancellation.
 * @param timeoutMs - longest wait for the preparation to become ready.
 * @throws when preparation fails, is cancelled, or outlives `timeoutMs`.
 */
export async function ensureSpeechReady(speech, signal, timeoutMs = 600_000) {
  if (typeof speech?.snapshot !== 'function' || typeof speech?.prepare !== 'function') return
  const read = () => {
    try {
      const catalog = speech.snapshot()
      const id = catalog?.selection?.providerId
      const entry = Array.isArray(catalog?.providers) ? catalog.providers.find((provider) => provider.id === id) : undefined
      return { id, phase: entry?.preparation?.phase }
    } catch {
      return { id: undefined, phase: undefined }
    }
  }
  let current = read()
  // No catalog information means there is nothing to prepare here.
  if (current.phase === undefined || current.phase === 'ready' || current.phase === 'standby') return
  speech.prepare(current.id)
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new Error('transcription was cancelled')
    if (Date.now() >= deadline) throw new Error(`the speech model is not ready (phase ${current.phase})`)
    await new Promise((resolve) => { setTimeout(resolve, 500) })
    current = read()
    if (current.phase === 'ready' || current.phase === 'standby') return
    if (current.phase === 'cancelled') throw new Error('the speech model preparation was cancelled')
  }
}

/**
 * Transcribe one recording.
 * @param options - `{ mode, path, language, command, ffmpeg, speech, signal, timeoutMs }`:
 *   `mode` is `dsh` (the DSH speech-to-text service, `speech`), `command`
 *   (`command` argv, `{file}` replaced by `path`, transcript on stdout) or `off`.
 * @returns `{ text, by }`; rejects when transcription fails.
 */
export async function transcribe(options) {
  const { mode, path, signal } = options
  const timeoutMs = options.timeoutMs ?? 180_000
  if (mode === 'command') {
    const command = Array.isArray(options.command) ? options.command.filter((part) => typeof part === 'string') : []
    if (command.length === 0) throw new Error('no transcription command is configured')
    const argv = command.some((part) => part.includes('{file}'))
      ? command.map((part) => part.replaceAll('{file}', path))
      : [...command, path]
    const text = (await runProgram(argv, signal, timeoutMs)).toString('utf8').trim()
    return { text, by: 'the configured transcription command' }
  }
  if (mode !== 'dsh') throw new Error('transcription is turned off')
  const speech = options.speech
  if (speech === undefined || typeof speech.resolve !== 'function') throw new Error('the DSH speech-to-text service is not enabled')
  const pcm = await runProgram(
    [options.ffmpeg || 'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-i', path, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'],
    signal,
    timeoutMs,
  )
  if (pcm.length === 0) throw new Error('the recording has no audio')
  await ensureSpeechReady(speech, signal, options.prepareTimeoutMs ?? 600_000)
  const spec = speech.resolve({
    audio: pcmToWave(pcm),
    ...(typeof options.language === 'string' && options.language.length > 0 ? { language: options.language } : {}),
  })
  const result = await speech.transcribe(spec, signal ?? new AbortController().signal)
  const provider = spec.provider?.info?.name ?? spec.provider?.info?.id
  return { text: String(result?.text ?? '').trim(), by: `DSH speech-to-text${provider ? ` (${provider})` : ''}` }
}

/**
 * The text the agent reads next to a spoken recording.
 * @param media - `{ kind, name, seconds }`.
 * @param outcome - `{ path, text, by, error }`.
 * @returns prompt text.
 */
export function transcriptNote(media, outcome) {
  const length = media.seconds === undefined ? '' : `, ${Math.floor(media.seconds / 60)}:${String(media.seconds % 60).padStart(2, '0')}`
  const where = typeof outcome.path === 'string' ? `the file is attached and saved at ${outcome.path}` : 'the file is attached'
  if (outcome.error !== undefined) {
    return `[Delta Chat ${media.kind} "${media.name}"${length}: not transcribed (${outcome.error}); ${where}]`
  }
  if (outcome.text.length === 0) {
    return `[Delta Chat ${media.kind} "${media.name}"${length}: ${outcome.by} heard no speech; ${where}]`
  }
  return `[Delta Chat ${media.kind} "${media.name}"${length}, transcribed by ${outcome.by}; the transcript may contain mistakes, and ${where} to check it]\n${outcome.text}`
}

/**
 * Recognise the prompt text the bot builds for a voice message — a Delta Chat
 * voice note or a mini-app recording — so the mini-app can show it as a voice
 * bubble instead of the raw `[Delta Chat voice message "…", 0:08, …]` header.
 * The prompt text itself stays unchanged for the model.
 * @param text - prompt text (after the Delta Chat sender line was stripped).
 * @returns `{ name, duration?, transcript?, by?, problem?, detail? }`, or
 *   undefined when the text is not a voice prompt.
 */
export function voicePromptInfo(text) {
  const raw = String(text ?? '')
  const newline = raw.indexOf('\n')
  const header = newline === -1 ? raw : raw.slice(0, newline)
  if (!header.startsWith('[Delta Chat voice message "') && !header.startsWith('[Voice message "')) return undefined
  const name = /^\[(?:Delta Chat voice message|Voice message) "([^"\n]+)"/u.exec(header)?.[1]
  if (name === undefined) return undefined
  const info = { name }
  const duration = /,\s*(\d{1,3}:\d{2})(?=[,;:])/u.exec(header)
  if (duration !== null) info.duration = duration[1]
  const rest = newline === -1 ? '' : raw.slice(newline + 1).trim()
  const by = /transcribed by (.+?); the transcript may contain mistakes,/u.exec(header)
  if (by !== null) {
    info.by = by[1]
    info.transcript = rest
    return info
  }
  const noSpeech = /: (.+?) heard no speech;/u.exec(header)
  if (noSpeech !== null) {
    info.by = noSpeech[1]
    info.problem = 'empty'
    return info
  }
  const failed = /: not transcribed \((.*?)\);/u.exec(header)
  if (failed !== null) {
    info.problem = 'error'
    info.detail = failed[1]
    return info
  }
  info.problem = 'off'
  return info
}
