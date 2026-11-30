import type { EntryRecord } from '@earendil-works/pi-durable'
import { imageUrl } from '../lib/entries.shared.ts'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isEntry = (value: Record<string, unknown>) =>
  typeof value.id === 'number' &&
  typeof value.conversationId === 'number' &&
  Array.isArray(value.model)

export function imageBlocks(entry: Pick<EntryRecord, 'model'>) {
  return (entry.model ?? []).flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.filter(
          (block): block is Extract<typeof block, { type: 'image' }> => block.type === 'image',
        )
      : [],
  )
}

function withoutImageData(entry: Record<string, unknown>) {
  let index = 0
  const model = (entry.model as unknown[]).map((message) => {
    if (!isObject(message) || !Array.isArray(message.content)) return message
    return {
      ...message,
      content: message.content.map((block: unknown) => {
        if (!isObject(block) || block.type !== 'image') return block
        const { data: _, ...rest } = block
        return {
          ...rest,
          url: imageUrl(entry.conversationId as number, entry.id as number, index++),
        }
      }),
    }
  })
  return { ...entry, model }
}

export function serveImagesByUrl<T>(value: T): T {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk)
    if (!isObject(node)) return node
    if (isEntry(node)) return withoutImageData(node)
    return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child)]))
  }
  return walk(value) as T
}
