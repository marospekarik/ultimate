import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionHost } from '../server/extensions.ts'
import { exec } from './exec.ts'
import { meansNone } from './errors.shared.ts'
import {
  audioExtension,
  OPENAI_SECRET,
  openaiError,
  openaiSecretOrNonOAuthKey,
  openaiTranscribe,
} from './openai.ts'
import { readSettings, userSettingsPath } from './settings.ts'

export const NO_TRANSCRIBER = `Voice needs a ChatGPT login or an OpenAI API key: sign in with ChatGPT, or add ${OPENAI_SECRET} in ⌘K → Secrets`
const CHATGPT_LOGIN = 'openai-codex'
const CHATGPT_LOGIN_ONLY_ENDPOINT = 'https://chatgpt.com/backend-api/transcribe'
const LOCAL_TIMEOUT_MS = 120_000
const OPENAI_TIMEOUT_MS = 65_000

type Host = Pick<ExtensionHost, 'userHome' | 'modelRuntime'>

async function localCommand(userHome: string) {
  const dictation = (await readSettings(userSettingsPath(userHome))).dictation
  const command =
    dictation && typeof dictation === 'object' && !Array.isArray(dictation)
      ? dictation.command
      : undefined
  return typeof command === 'string' && command.trim() ? command.trim() : undefined
}

export async function transcriber(
  host: Host,
  signal?: AbortSignal,
): Promise<'local' | 'cloud' | undefined> {
  if (await localCommand(host.userHome)) return 'local'
  return (await cloudCredentialsLoginFirst(host, signal)).length ? 'cloud' : undefined
}

export async function transcribeLocally(
  command: string,
  audio: Blob,
  signal: AbortSignal,
  { timeoutMs = LOCAL_TIMEOUT_MS, silence = false }: { timeoutMs?: number; silence?: boolean } = {},
) {
  const folder = await mkdtemp(join(tmpdir(), 'ultimate-dictation-'))
  try {
    const file = join(folder, `recording.${audioExtension(audio.type)}`)
    await writeFile(file, Buffer.from(await audio.arrayBuffer()), { mode: 0o600 })
    const timeout = AbortSignal.timeout(timeoutMs)
    const { stdout } = await exec('sh', ['-c', `${command} "$1"`, 'sh', file], {
      signal: AbortSignal.any([signal, timeout]),
      killSignal: 'SIGKILL',
    }).catch((error: { code?: unknown; stderr?: string; message: string }) => {
      if (signal.aborted) throw error
      if (timeout.aborted)
        throw new Error(`Local transcription timed out after ${timeoutMs / 1000} s`)
      const reason = error.stderr?.trim() || error.message
      throw new Error(
        typeof error.code === 'number'
          ? `Local transcription failed (exit ${error.code}): ${reason}`
          : `Local transcription failed: ${reason}`,
      )
    })
    const text = stdout.trim()
    if (!text && !silence) throw new Error('Local transcription printed nothing')
    return text
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

type Credential = { kind: 'login'; token: string } | { kind: 'key'; key: string }
type Attempt = { status: number; text?: string; detail?: string }

async function cloudCredentialsLoginFirst(host: Host, signal?: AbortSignal) {
  const found: Credential[] = []
  if (host.modelRuntime.getProviderAuthStatus(CHATGPT_LOGIN).configured) {
    const login = await host.modelRuntime.getAuth(CHATGPT_LOGIN, { signal }).catch(meansNone)
    if (login?.auth.apiKey) found.push({ kind: 'login', token: login.auth.apiKey })
  }
  const key = await openaiSecretOrNonOAuthKey(host, signal).catch(meansNone)
  if (key) found.push({ kind: 'key', key })
  return found
}

async function chatgptTranscribe(
  token: string,
  audio: Blob,
  signal: AbortSignal,
): Promise<Attempt> {
  const form = new FormData()
  form.set('file', audio, `recording.${audioExtension(audio.type)}`)
  form.set('model', 'gpt-transcribe')
  const response = await fetch(CHATGPT_LOGIN_ONLY_ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal,
  })
  if (!response.ok) {
    const { status, message } = await openaiError(response)
    return { status, detail: message }
  }
  const answer: { text?: unknown } | undefined = await response.json().catch(meansNone)
  return typeof answer?.text === 'string'
    ? { status: response.status, text: answer.text }
    : { status: 502, detail: 'no text in the answer' }
}

function failure(credential: Credential, { status, detail }: Attempt) {
  const said = detail ? ` (${detail})` : ''
  if (status === 413) return 'The recording is too large to transcribe'
  if (credential.kind === 'login') {
    if (status === 401) return `OpenAI refused the ChatGPT login${said}: sign in with ChatGPT again`
    if (status === 403)
      return `ChatGPT refused the transcription (HTTP 403)${said}: try again, or add ${OPENAI_SECRET} in ⌘K → Secrets`
    if (status === 429)
      return `ChatGPT is rate-limiting transcription${said}: try again in a minute`
    return `Transcription through the ChatGPT login failed (HTTP ${status})${detail ? `: ${detail}` : ''}`
  }
  if (status === 401) return `OpenAI rejected the API key: check ${OPENAI_SECRET} in ⌘K → Secrets`
  if (status === 429) return `OpenAI is rate-limiting transcription${said}: try again in a minute`
  return `Transcription failed (HTTP ${status})${detail ? `: ${detail}` : ''}`
}

const nextCredentialMayServe = (status: number) =>
  status === 401 || status === 403 || status === 429

async function attempt(credential: Credential, audio: Blob, deadline: AbortSignal) {
  const sent =
    credential.kind === 'key'
      ? openaiTranscribe(credential.key, audio, deadline)
      : chatgptTranscribe(credential.token, audio, deadline)
  return sent.catch((error: unknown) => {
    if (error instanceof Error && error.name === 'TimeoutError')
      throw new Error('Transcription timed out: try a shorter recording')
    throw new Error(
      `Transcription failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  })
}

export async function transcribe(
  host: Host,
  audio: Blob,
  signal: AbortSignal,
  options: { silence?: boolean } = {},
) {
  const local = await localCommand(host.userHome)
  if (local) return transcribeLocally(local, audio, signal, options)
  const [best, next] = await cloudCredentialsLoginFirst(host, signal)
  if (!best) throw new Error(NO_TRANSCRIBER)
  const deadlineSharedByFallback = AbortSignal.any([signal, AbortSignal.timeout(OPENAI_TIMEOUT_MS)])
  const first = await attempt(best, audio, deadlineSharedByFallback)
  if (first.text !== undefined) return first.text.trim()
  if (next && nextCredentialMayServe(first.status)) {
    const second = await attempt(next, audio, deadlineSharedByFallback)
    if (second.text !== undefined) return second.text.trim()
    throw new Error(`${failure(best, first)} · ${failure(next, second)}`)
  }
  throw new Error(failure(best, first))
}
