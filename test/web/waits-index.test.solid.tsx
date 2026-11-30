import { createStore, flush, reconcile, untrack } from 'solid-js'
import { expect, it } from 'vitest'
import { messagesFrom } from '../../lib/waits.web.ts'
import type { WaitFacts } from '../../lib/waits.web.ts'

type Board = { messages: WaitFacts['messages'][number][] }

it('sees messages a store appends to the same array, also once the board is trimmed to its cap', () => {
  const message = (id: number, from: number) => ({
    id,
    from,
    to: 1,
    reply: true,
    state: 'delivered',
  })
  const [docs, setDocs] = createStore<{ board: Board }>({ board: { messages: [message(1, 2)] } })
  const follow = (next: Board) =>
    setDocs((draft) => {
      reconcile(structuredClone(next), null)(draft.board)
    })
  const settle = (next: Board) => {
    follow(next)
    flush()
  }
  const board = () => untrack(() => docs.board.messages)
  const proxy = board()
  expect(messagesFrom(proxy, 3)).toHaveLength(0)

  settle({ messages: [message(1, 2), message(2, 3)] })
  expect(board()).toBe(proxy)
  expect(messagesFrom(proxy, 3)).toHaveLength(1)

  settle({ messages: [message(2, 3), message(3, 3)] })
  expect(messagesFrom(proxy, 3).map((m) => m.id)).toEqual([2, 3])
})
