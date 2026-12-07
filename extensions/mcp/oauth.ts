import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  McpRefreshLockBusyError,
  McpSignInCancelledError,
  responseFromRedirectUrl,
  startMcpSignIn,
  waitForLoopbackSignIn,
} from '@earendil-works/pi-mcp/oauth'
import type {
  McpAuthorizationResponse,
  McpClientMetadataDocuments,
  McpLoopbackCallback,
  McpOAuthServerStore,
  McpOAuthState,
  McpSignInOptions,
  McpSignInRedirect,
  OAuthChallenge,
} from '@earendil-works/pi-mcp/oauth'
import { readJson, writeJson } from '../../lib/json-file.ts'
import { acquireLock } from '../../lib/lock.ts'
import { inProcess, settled, sqliteCode } from '../../lib/errors.shared.ts'

// Pi upstream: @earendil-works/pi-coding-agent@1.8.0 src/extensions/mcp/oauth.ts — pi's Client ID Metadata Documents on pi.dev (PI_CLIENT_METADATA_DOCUMENTS and isClientMetadataDocumentCallback), not exported. They list loopback redirect URIs on /callback, any port. Drop when pi-mcp exports pi's client identity.
const PI_CLIENT_DOCUMENTS: McpClientMetadataDocuments = {
  baseUrl: 'https://pi.dev/oauth',
  listsRedirectUrl: (redirectUrl) => {
    const url = new URL(redirectUrl)
    return url.hostname !== '[::1]' && url.pathname === '/callback'
  },
}
const SETTINGS = {}
const CLIENT = { clientName: 'Ultimate', clientMetadataDocuments: PI_CLIENT_DOCUMENTS }
const REFRESH_LOCK_WAIT_MS = 25_000
const FILE_LOCK_WAIT_MS = 10_000

type States = Record<string, McpOAuthState>

async function locked<T>(path: string, waitMs: number, work: () => Promise<T>) {
  const lock = await acquireLock(path, { pid: process.pid }, waitMs)
  try {
    return await work()
  } finally {
    await lock.close()
  }
}

export function authStore(userHome: string) {
  const path = join(userHome, '.ultimate/mcp-auth.json')
  const locks = join(userHome, '.ultimate/mcp-auth-locks')
  const read = () => readJson<States>(path, {})
  const ensureLockDir = () => mkdir(locks, { recursive: true, mode: 0o700 })
  const edit = async (change: (states: States) => void) => {
    await ensureLockDir()
    await locked(join(locks, 'file'), FILE_LOCK_WAIT_MS, async () => {
      const states = await read()
      change(states)
      await writeJson(path, states, { mode: 0o600 })
    })
  }
  return {
    forServer(name: string, serverUrl: string): McpOAuthServerStore {
      const key = `${name}|${new URL(serverUrl).href}`
      const lockPath = join(locks, createHash('sha256').update(key).digest('hex').slice(0, 16))
      return {
        load: async () => (await read())[key],
        save: (state) =>
          edit((states) => {
            states[key] = state
          }),
        async withRefreshLock(fn) {
          await ensureLockDir()
          try {
            return await locked(lockPath, REFRESH_LOCK_WAIT_MS, fn)
          } catch (error) {
            const busy = error instanceof Error && sqliteCode(error.cause) === 5
            if (busy) throw new McpRefreshLockBusyError()
            throw error
          }
        },
      }
    },
    remove: (name: string, serverUrl: string) =>
      edit((states) => {
        delete states[`${name}|${new URL(serverUrl).href}`]
      }),
  }
}

export type AuthStore = ReturnType<typeof authStore>

export const authProvider = (
  store: McpOAuthServerStore,
  serverUrl: string,
  onChallenge: (challenge: OAuthChallenge) => void,
) => createMcpAuthProvider({ ...CLIENT, serverUrl, store, settings: () => SETTINGS, onChallenge })

type Pending = {
  options: McpSignInOptions
  authorization: McpSignInRedirect
  loopback: McpLoopbackCallback
  stop: AbortController
  finishing?: Promise<void>
}

export function signIns(onSignedIn: (name: string) => Promise<void>) {
  const pending = new Map<string, Pending>()
  const latestStart = new Map<string, object>()
  const starting = new Map<string, Promise<unknown>>()
  let closed = false

  async function drop(name: string) {
    const sign = pending.get(name)
    if (!sign) return
    pending.delete(name)
    sign.stop.abort()
    await sign.loopback.callback.close()
  }

  function finish(name: string, sign: Pending, response: McpAuthorizationResponse) {
    if (pending.get(name) !== sign) throw new Error(`No sign-in to ${name} is in progress`)
    sign.finishing ??= completeMcpSignIn({
      ...sign.options,
      authorization: sign.authorization,
      response,
    }).then(
      async () => {
        await drop(name)
        await onSignedIn(name)
      },
      (error: unknown) => {
        delete sign.finishing
        throw error
      },
    )
    return sign.finishing
  }

  return {
    has: (name: string) => pending.has(name),
    async start(
      name: string,
      serverUrl: string,
      store: McpOAuthServerStore,
      challenge: OAuthChallenge | undefined,
    ): Promise<{ url?: string }> {
      const attempt = {}
      latestStart.set(name, attempt)
      const superseded = () => closed || latestStart.get(name) !== attempt
      const run = settled(starting.get(name) ?? Promise.resolve()).then(async () => {
        if (superseded()) throw new Error(`The sign-in to ${name} was replaced`)
        return begin(name, serverUrl, store, challenge, superseded)
      })
      starting.set(name, run)
      try {
        return await run
      } finally {
        if (starting.get(name) === run) starting.delete(name)
      }
    },
    async complete(name: string, redirectUrl: string) {
      const sign = pending.get(name)
      if (!sign) throw new Error(`No sign-in to ${name} is in progress: press Sign in again`)
      await finish(name, sign, responseFromRedirectUrl(redirectUrl, sign.authorization))
    },
    drop,
    close() {
      closed = true
      return Promise.all([...pending.keys()].map(drop))
    },
  }

  async function begin(
    name: string,
    serverUrl: string,
    store: McpOAuthServerStore,
    challenge: OAuthChallenge | undefined,
    superseded: () => boolean,
  ): Promise<{ url?: string }> {
    await drop(name)
    const loopback = await listenForLoopbackSignIn({
      serverUrl,
      store,
      settings: SETTINGS,
      clientMetadataDocuments: PI_CLIENT_DOCUMENTS,
    })
    const options = {
      ...CLIENT,
      settings: SETTINGS,
      serverUrl,
      store,
      redirectUrl: loopback.redirectUrl,
      challenge,
    }
    let started
    try {
      started = await startMcpSignIn(options)
    } catch (error) {
      await loopback.callback.close()
      throw error
    }
    if (started.kind === 'authorized' || superseded()) {
      await loopback.callback.close()
      if (started.kind === 'redirect') throw new Error(`The sign-in to ${name} was replaced`)
      await onSignedIn(name)
      return {}
    }
    const sign: Pending = {
      options,
      authorization: started,
      loopback,
      stop: new AbortController(),
    }
    pending.set(name, sign)
    inProcess(
      'a sign-in waits in this process; after a restart the user starts it again',
      waitForLoopbackSignIn({
        callback: loopback.callback,
        authorization: started,
        signal: sign.stop.signal,
      })
        .then((response) => finish(name, sign, response))
        .catch((error: unknown) => {
          if (error instanceof McpSignInCancelledError || pending.get(name) !== sign) return
          console.warn(`MCP ${name}: the sign-in callback failed (${(error as Error).name})`)
        }),
    )
    return { url: started.authorizationUrl }
  }
}
