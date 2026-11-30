import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { context } from '../server/harness.ts'
import { attach, fauxServer, temp, until } from './helpers.ts'
import type { HistoryResponse } from '../shared/protocol.ts'

it('serves tool-result images by URL in the view, ops and history, and the URL returns the bytes', async () => {
  const home = await temp('ultimate-images-')
  const server = await fauxServer({ ultimateRoot: resolve('.'), home, userHome: home })
  try {
    const id = server.root.id
    const bytes = Buffer.from('not really a png')
    const data = bytes.toString('base64')
    const stream = await attach(server)
    const entry = await server.harness.commit(
      (tx) =>
        tx.appendEntry(id, {
          kind: 'pi.tool',
          model: [
            {
              role: 'toolResult',
              toolCallId: 'call-1',
              toolName: 'browser',
              isError: false,
              timestamp: 1,
              content: [
                { type: 'text', text: 'PNG: shot.png' },
                { type: 'image', data, mimeType: 'image/png' },
                { type: 'image', data, mimeType: 'image/png' },
                { type: 'image', data, mimeType: 'image/svg+xml' },
              ],
            },
          ],
        }),
      context,
    )
    await until(() => stream.view().entries.at(-1)?.id === entry.id)
    const shown = JSON.stringify(stream.view().entries.at(-1))
    expect(shown).not.toContain(data)
    expect(shown).toContain(`/api/conversations/${id}/entries/${entry.id}/images/1`)
    await stream.close()

    const history = (await (
      await fetch(`${server.url}/api/conversations/${id}/history?before=${entry.id + 1}`)
    ).json()) as HistoryResponse
    const content = (history.entries[0].model![0] as unknown as { content: { url?: string }[] })
      .content
    expect(content[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      url: `/api/conversations/${id}/entries/${entry.id}/images/0`,
    })

    const image = await fetch(`${server.url}${content[2].url!}`)
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect(image.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect(Buffer.from(await image.arrayBuffer())).toEqual(bytes)
    const missing = await fetch(
      `${server.url}/api/conversations/${id}/entries/${entry.id}/images/3`,
    )
    expect(missing.status).toBe(404)
    const svg = await fetch(`${server.url}/api/conversations/${id}/entries/${entry.id}/images/2`)
    expect(svg.status).toBe(404)

    const stored = (await server.root.context(context)).entries.at(-1)!
    expect(JSON.stringify(stored)).toContain(data)
  } finally {
    await server.close()
  }
})
