import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import mcp, { actions, secrets } from '../server.ts'
import { actions as secretActions } from '../../secrets/server.ts'
import { writeSecret } from '../../secrets/store.ts'
import type { McpServerStatus } from '../refs.ts'
import { removeTemp, temp, until, createTestExtensionHost } from '../../../test/helpers.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close()
})

const echoTools = [
  {
    name: 'echo',
    description: 'Says it back',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  },
  {
    name: 'shout',
    description: 'Says it loud',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
  },
]

/** A Streamable HTTP MCP server with `tools` (by default `echo` and `shout`), answering only requests that carry the
 * token. A call with `{text: 'busy'}` is refused with a 429, as a rate-limited gateway does; `shout` without `text` gets
 * invalid params. Like Tool Gateway, it refuses a tool it does not list with an error result. */
let initializes = 0
async function serve(token: string, tools: object[] = echoTools) {
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end('{"error":"unauthorized"}')
      return
    }
    let text = ''
    request.on('data', (chunk) => (text += chunk))
    request.on('end', () => {
      const message = JSON.parse(text)
      if (message.method === 'initialize') initializes++
      const params = message.params ?? {}
      const args = params.arguments ?? {}
      if (message.id === undefined) {
        response.writeHead(202).end()
        return
      }
      if (args.text === 'busy') {
        response.writeHead(429, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { content: [{ type: 'text', text: 'ratelimited' }], isError: true },
          }),
        )
        return
      }
      const refuse = (reason: string) =>
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { content: [{ type: 'text', text: reason }], isError: true },
          }),
        )
      if (
        message.method === 'tools/call' &&
        !tools.some((tool) => (tool as { name: string }).name === params.name)
      ) {
        refuse(
          `Tool "${params.name}" is not exposed by this gateway. Use tools/list to see the currently available operations.`,
        )
        return
      }
      if (params.name === 'shout' && args.text === undefined) {
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32602, message: 'text is required' },
          }),
        )
        return
      }
      const results: Record<string, unknown> = {
        initialize: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'echo', version: '1.0.0' },
        },
        'tools/list': { tools },
        'tools/call': {
          content: [{ type: 'text', text: `echo: ${args.text ?? ''}` }],
          isError: args.text === undefined,
        },
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({ jsonrpc: '2.0', id: message.id, result: results[message.method] }),
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`
}

it('connects configured servers, lists and calls their tools, and isolates a failing one', async () => {
  const root = await temp()
  cleanup.push(() => removeTemp(root))
  const url = await serve('s3cret')
  await writeSecret(root, 'ECHO_TOKEN', 's3cret')
  await mkdir(join(root, '.ultimate'), { recursive: true })
  await writeFile(
    join(root, '.ultimate/settings.json'),
    JSON.stringify({
      mcpServers: {
        echo: { type: 'http', url, headers: { Authorization: 'Bearer ${ECHO_TOKEN}' } },
        locked: { url },
        broken: { args: ['no command'] },
      },
    }),
  )
  const closers: (() => Promise<void>)[] = []
  const host = createTestExtensionHost({
    userHome: root,
    projectRoot: root,
    projectSettings: async () => ({}),
    onOpen: (callback: () => Promise<void>) => void callback(),
    onClose: (callback: () => Promise<void>) => closers.push(callback),
  })
  const [tool] = (await mcp(host)).tools!
  cleanup.push(async () => {
    for (const close of closers) await close()
  })
  const status = () => actions.status(null, { host } as never) as unknown as McpServerStatus[]
  await until(() => status().every((server) => server.state !== 'connecting'))
  expect(status()).toMatchObject([
    { name: 'echo', state: 'connected', tools: 2 },
    { name: 'locked', state: 'needs-sign-in' },
    { name: 'broken', state: 'failed', error: 'Invalid entry: needs a command or a url' },
  ])
  const run = (args: unknown) =>
    tool.execute(args as never, {} as never, { abortSignal: new AbortController().signal } as never)

  expect(JSON.stringify(await run({ server: 'echo' }))).toContain('echo: Says it back')
  expect(await run({ server: 'echo', tool: 'echo', args: { text: 'hi' } })).toEqual({
    output: [{ type: 'text', text: 'echo: hi' }],
    isError: false,
  })
  const refused = await run({ server: 'echo', tool: 'echo', args: {} })
  expect(refused).toMatchObject({ isError: true })
  expect(JSON.stringify(refused)).toContain('echo input: {\\"type\\":\\"object\\"')
  const shout = await run({ server: 'echo', tool: 'shout', args: { loud: true } })
  expect(shout).toMatchObject({ isError: true })
  expect(JSON.stringify(shout)).toContain('text is required')
  expect(JSON.stringify(shout)).toContain('\\"required\\":[\\"text\\"]')
  const connections = initializes
  expect(await run({ server: 'echo', tool: 'echo', args: { text: 'busy' } })).toMatchObject({
    isError: true,
  })
  expect(await run({ server: 'echo', tool: 'echo', args: { text: 'hi' } })).toMatchObject({
    isError: false,
  })
  expect(initializes).toBe(connections)
  expect(await run({ server: 'locked', tool: 'echo' })).toMatchObject({
    isError: true,
    output: [{ text: expect.stringContaining('MCP server locked needs an OAuth sign-in') }],
  })
})

it('lists a server too large for one tool result by name, and gives the schemas of the tools a match names', async () => {
  const root = await temp()
  cleanup.push(() => removeTemp(root))
  const tools = Array.from({ length: 200 }, (_, index) => ({
    name: `tool_${index}`,
    description: `Does thing ${index}`,
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'x'.repeat(300) } },
    },
  }))
  const url = await serve('token', tools)
  const shortTools = Array.from({ length: 700 }, (_, index) => ({
    name: `short_${index}`,
    inputSchema: { type: 'object' },
  }))
  const shortUrl = await serve('token', shortTools)
  const headers = { Authorization: 'Bearer token' }
  const closers: (() => Promise<void>)[] = []
  const host = createTestExtensionHost({
    userHome: root,
    projectRoot: root,
    projectSettings: async () => ({
      mcpServers: { many: { url, headers }, short: { url: shortUrl, headers } },
    }),
    onOpen: (callback: () => Promise<void>) => void callback(),
    onClose: (callback: () => Promise<void>) => closers.push(callback),
  })
  const [tool] = (await mcp(host)).tools!
  cleanup.push(async () => {
    for (const close of closers) await close()
  })
  const status = () => actions.status(null, { host } as never) as unknown as McpServerStatus[]
  await until(() => status().every((server) => server.state === 'connected'))
  const text = async (args: unknown) => {
    const result = await tool.execute(args as never, {} as never, {} as never)
    return (result.output as { text: string }[])[0].text
  }

  const listing = await text({ server: 'many' })
  expect(Buffer.byteLength(listing)).toBeLessThan(50 * 1024)
  expect(listing).toContain('\ntool_199')
  expect(listing).toContain('match')
  expect(listing).not.toContain('input:')

  const matched = await text({ server: 'many', match: '^TOOL_19\\d$' })
  expect(matched).toContain('tool_199: Does thing 199\n  input: {"type":"object"')
  expect(matched).toContain('tool_190: ')
  expect(matched).not.toContain('tool_1: ')
  expect(await text({ server: 'many', match: '(?i)^TOOL_19\\d$' })).toContain('tool_199: ')

  const short = await text({ server: 'short' })
  expect(short).toContain('\nshort_699')
  expect(short).not.toContain('input:')
})

it("answers a guessed tool name with the server's real names", async () => {
  const root = await temp()
  cleanup.push(() => removeTemp(root))
  const tool = (name: string) => ({ name, inputSchema: { type: 'object' } })
  const url = await serve('token', [
    tool('gws_docs_read'),
    tool('gws_docs_list_comments'),
    ...Array.from({ length: 40 }, (_, index) => tool(`gws_sheets_${index}`)),
    tool('observe_query'),
  ])
  const closers: (() => Promise<void>)[] = []
  const host = createTestExtensionHost({
    userHome: root,
    projectRoot: root,
    projectSettings: async () => ({
      mcpServers: { gateway: { url, headers: { Authorization: 'Bearer token' } } },
    }),
    onOpen: (callback: () => Promise<void>) => void callback(),
    onClose: (callback: () => Promise<void>) => closers.push(callback),
  })
  const [mcpTool] = (await mcp(host)).tools!
  cleanup.push(async () => {
    for (const close of closers) await close()
  })
  const status = () => actions.status(null, { host } as never) as unknown as McpServerStatus[]
  await until(() => status().every((server) => server.state === 'connected'))
  const call = async (name: string) => {
    const result = await mcpTool.execute(
      { server: 'gateway', tool: name, args: {} },
      {} as never,
      {} as never,
    )
    expect(result.isError).toBe(true)
    return (result.output as { text: string }[]).map((part) => part.text)
  }

  const [refusal, hint] = await call('gws_docs_get')
  expect(refusal).toContain('is not exposed by this gateway')
  expect(hint).toMatch(/^gateway lists no tool gws_docs_get\. Its gws_ tools: gws_docs_read, /)
  expect(hint).toContain('gws_docs_list_comments')
  expect(hint).not.toContain('observe_query')
  expect(hint).toContain(', and 12 more: mcp {server: "gateway", match: "^gws_"} lists them all.')
  expect((await call('list_alert_rules'))[1]).toContain('Its tools: ')
})

it('declares each ${NAME} of the configured servers as a secret, missing until it is written', async () => {
  const root = await temp()
  cleanup.push(() => removeTemp(root))
  await mkdir(join(root, '.ultimate'), { recursive: true })
  await writeFile(
    join(root, '.ultimate/settings.json'),
    JSON.stringify({
      mcpServers: {
        executor: {
          url: 'https://example.com/mcp',
          headers: { 'CF-Access-Client-Id': '${CF_ACCESS_CLIENT_ID}' },
        },
      },
    }),
  )
  const closers: (() => Promise<void>)[] = []
  const host = createTestExtensionHost({
    userHome: root,
    projectRoot: root,
    projectSettings: async () => ({
      mcpServers: { tool: { command: 'x', env: { KEY: '${CF_ACCESS_CLIENT_ID}' } } },
    }),
    onOpen: (callback: () => Promise<void>) => void callback(),
    onClose: (callback: () => Promise<void>) => closers.push(callback),
    modelRuntime: { getProviderAuthStatus: () => ({ configured: false }) },
  })
  await mcp(host)
  cleanup.push(async () => {
    for (const close of closers) await close()
  })
  const declared = await secrets(host)
  expect(declared).toEqual([
    { name: 'CF_ACCESS_CLIENT_ID', description: 'Used by the MCP servers executor, tool' },
  ])
  const extensions = () => [{ name: 'mcp', enabled: true, server: { secrets: declared } }]
  const list = () => secretActions.list(null, { host: { ...host, extensions } } as never)
  expect(await list()).toMatchObject([
    { name: 'CF_ACCESS_CLIENT_ID', declaredBy: ['mcp'], set: false },
  ])
  const status = () => actions.status(null, { host } as never) as unknown as McpServerStatus[]
  await until(() => status().every((server) => server.state !== 'connecting'))
  expect(status()[0]).toMatchObject({ name: 'executor', missing: 'CF_ACCESS_CLIENT_ID' })

  await writeSecret(root, 'CF_ACCESS_CLIENT_ID', 'id')
  expect(await list()).toMatchObject([{ name: 'CF_ACCESS_CLIENT_ID', set: true }])
})

it('leaves a server switched off for a project out of that project, with no mcp tool there', async () => {
  const home = await temp()
  cleanup.push(() => removeTemp(home))
  const here = join(home, 'here')
  const elsewhere = join(home, 'elsewhere')
  await mkdir(here)
  await mkdir(elsewhere)
  await mkdir(join(home, '.ultimate'))
  const settings = JSON.stringify({ mcpServers: { echo: { command: 'true' } } })
  await writeFile(join(home, '.ultimate/settings.json'), settings)
  const load = async (projectRoot: string) => {
    const host = createTestExtensionHost({
      userHome: home,
      projectRoot,
      projectSettings: async () => ({}),
      onOpen: () => {},
      onClose: () => {},
      reloadSelf: async () => {},
    })
    const extension = await mcp(host)
    return {
      tools: extension.tools?.map((tool) => tool.name) ?? [],
      status: actions.status(null, { host } as never) as unknown as McpServerStatus[],
      choose: (args: object) => actions.choose({ name: 'echo', ...args }, { host } as never),
    }
  }

  await (await load(here)).choose({ only: true })
  expect(await load(here)).toMatchObject({ tools: ['mcp'], status: [{ only: true }] })
  expect(await load(elsewhere)).toMatchObject({ tools: [], status: [{ state: 'off' }] })

  await (await load(here)).choose({ enabled: false })
  expect((await load(here)).tools).toEqual([])
  await (await load(here)).choose({ only: false })
  expect((await load(elsewhere)).tools).toEqual(['mcp'])

  await (await load(here)).choose({ enabled: false })
  expect((await load(here)).tools).toEqual([])
  expect((await load(elsewhere)).tools).toEqual(['mcp'])
  await (await load(here)).choose({ enabled: true })
  expect(JSON.parse(await readFile(join(home, '.ultimate/mcp.json'), 'utf8'))).toEqual({
    servers: {},
  })
  expect(await readFile(join(home, '.ultimate/settings.json'), 'utf8')).toBe(settings)
})

/** An MCP server behind OAuth, with its own protected-resource and authorization-server metadata, an authorization
 * endpoint that redirects back with a code at once, and a token endpoint that issues and refreshes tokens. While
 * `held` names a path, its answers wait in `held.waiting` until the test calls them. */
async function serveOAuth() {
  let base = ''
  const issued = { codes: 0, exchanges: 0, refreshes: 0, token: '' }
  const held = { path: '', waiting: [] as (() => void)[] }
  const challenges = new Map<string, string>()
  const server = createServer((request, response) => {
    if (new URL(request.url!, base).pathname === held.path) {
      held.waiting.push(() => answer(request, response))
      return
    }
    answer(request, response)
  })
  const answer = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url!, base)
    const json = (value: unknown) =>
      void response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(value))
    const metadata: Record<string, unknown> = {
      '/.well-known/oauth-protected-resource/mcp': {
        resource: `${base}/mcp`,
        authorization_servers: [base],
      },
      '/.well-known/oauth-authorization-server': {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        client_id_metadata_document_supported: true,
      },
    }
    if (url.pathname in metadata) {
      json(metadata[url.pathname])
      return
    }
    if (url.pathname === '/authorize') {
      const back = new URL(url.searchParams.get('redirect_uri')!)
      back.searchParams.set('code', `code-${++issued.codes}`)
      challenges.set(`code-${issued.codes}`, url.searchParams.get('code_challenge')!)
      back.searchParams.set('state', url.searchParams.get('state')!)
      response.writeHead(302, { location: back.href }).end()
      return
    }
    let text = ''
    request.on('data', (chunk) => (text += chunk))
    request.on('end', () => {
      if (url.pathname === '/token') {
        const form = new URLSearchParams(text)
        if (form.get('grant_type') === 'refresh_token') issued.refreshes++
        else {
          issued.exchanges++
          const verifier = createHash('sha256')
            .update(form.get('code_verifier')!)
            .digest('base64url')
          if (verifier !== challenges.get(form.get('code')!)) {
            response.writeHead(400, { 'content-type': 'application/json' })
            response.end('{"error":"invalid_grant"}')
            return
          }
        }
        issued.token = `access-${issued.codes}-${issued.refreshes}`
        json({
          access_token: issued.token,
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: `refresh-${issued.refreshes}`,
        })
      } else if (request.method !== 'POST') response.writeHead(405).end()
      else if (request.headers.authorization !== `Bearer ${issued.token}` || !issued.token)
        response
          .writeHead(401, {
            'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
          })
          .end()
      else rpc(JSON.parse(text))
    })
    const rpc = (message: {
      id?: number
      method: string
      params?: { protocolVersion?: string }
    }) => {
      if (message.id === undefined) {
        response.writeHead(202).end()
        return
      }
      const results: Record<string, unknown> = {
        initialize: {
          protocolVersion: message.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'board', version: '1.0.0' },
        },
        'tools/list': { tools: echoTools },
      }
      json({ jsonrpc: '2.0', id: message.id, result: results[message.method] })
    }
  }
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  cleanup.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return { url: `${base}/mcp`, issued, held }
}

it('signs in to a server behind OAuth through the loopback redirect or a pasted one, refreshes after a 401, keeps its tokens private and signs out', async () => {
  const root = await temp()
  cleanup.push(() => removeTemp(root))
  const { url, issued } = await serveOAuth()
  const closers: (() => Promise<void>)[] = []
  const host = createTestExtensionHost({
    userHome: root,
    projectRoot: root,
    projectSettings: async () => ({ mcpServers: { board: { url } } }),
    onOpen: (callback: () => Promise<void>) => void callback(),
    onClose: (callback: () => Promise<void>) => closers.push(callback),
  })
  await mcp(host)
  cleanup.push(async () => {
    for (const close of closers) await close()
  })
  const context = { host } as never
  const status = () => (actions.status(null, context) as unknown as McpServerStatus[])[0]
  await until(() => status().state === 'needs-sign-in')
  expect(status().retryAt).toBeUndefined()

  const results: unknown[] = []
  const { url: authorize } = (await actions.signIn({ name: 'board' }, context)) as { url: string }
  expect(status()).toMatchObject({ state: 'needs-sign-in', signingIn: true })
  const redirect = (await fetch(authorize, { redirect: 'manual' })).headers.get('location')!
  await fetch(redirect)
  await until(() => status().state === 'connected')
  expect(status()).toMatchObject({ tools: 2, signedIn: true })
  expect(status().signingIn).toBeUndefined()
  const file = join(root, '.ultimate/mcp-auth.json')
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await readFile(file, 'utf8')).toContain(issued.token)

  await actions.signOut({ name: 'board' }, context)
  expect(await readFile(file, 'utf8')).not.toContain('access-')
  issued.token = ''
  await until(() => status().state === 'needs-sign-in')

  const second = (await actions.signIn({ name: 'board' }, context)) as { url: string }
  const pasted = (await fetch(second.url, { redirect: 'manual' })).headers.get('location')!
  await expect(
    actions.completeSignIn({ name: 'board', redirectUrl: 'http://127.0.0.1:1/elsewhere' }, context),
  ).rejects.toThrow('does not match')
  results.push(await actions.completeSignIn({ name: 'board', redirectUrl: pasted }, context))
  expect(status()).toMatchObject({ state: 'connected', signedIn: true })
  expect(issued.codes).toBe(2)

  issued.token = 'expired elsewhere'
  await actions.reconnect({ name: 'board' }, context)
  expect(status()).toMatchObject({ state: 'connected', signedIn: true })
  expect(issued).toMatchObject({ codes: 2, refreshes: 1 })
  results.push(status(), await actions.signIn({ name: 'board' }, context))
  expect(JSON.stringify(results)).not.toMatch(/access-|refresh-/)
})

it('keeps one sign-in per server when sign-ins start together, complete twice or start while it closes', async () => {
  const root = await temp()
  cleanup.push(() => removeTemp(root))
  const { url, issued, held } = await serveOAuth()
  const closers: (() => Promise<void>)[] = []
  const host = createTestExtensionHost({
    userHome: root,
    projectRoot: root,
    projectSettings: async () => ({ mcpServers: { board: { url } } }),
    onOpen: (callback: () => Promise<void>) => void callback(),
    onClose: (callback: () => Promise<void>) => closers.push(callback),
  })
  await mcp(host)
  const close = async () => {
    for (const closer of closers.splice(0)) await closer()
  }
  cleanup.push(close)
  const context = { host } as never
  const status = () => (actions.status(null, context) as unknown as McpServerStatus[])[0]
  await until(() => status().state === 'needs-sign-in')
  const signIn = () => actions.signIn({ name: 'board' }, context) as Promise<{ url: string }>

  held.path = '/.well-known/oauth-authorization-server'
  const older = signIn()
  await until(() => held.waiting.length === 1)
  const newer = signIn()
  held.path = ''
  held.waiting[0]()
  await expect(older).rejects.toThrow('replaced')
  const { url: authorize } = await newer
  expect(status().signingIn).toBe(true)

  held.path = '/token'
  const redirect = (await fetch(authorize, { redirect: 'manual' })).headers.get('location')!
  const loopback = fetch(redirect)
  await until(() => held.waiting.length === 2)
  const pasted = actions.completeSignIn({ name: 'board', redirectUrl: redirect }, context)
  held.path = ''
  held.waiting[1]()
  await Promise.all([loopback, pasted])
  expect(issued.exchanges).toBe(1)
  await until(() => status().state === 'connected')
  expect(status().signedIn).toBe(true)

  await actions.signOut({ name: 'board' }, context)
  issued.token = ''
  await until(() => status().state === 'needs-sign-in')
  const late = signIn()
  await close()
  await expect(late).rejects.toThrow('replaced')
  expect(status().signingIn).toBeUndefined()
})
