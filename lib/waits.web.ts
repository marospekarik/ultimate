import { isOpen, openQuestion } from './message-state.shared.ts'

export type Wait =
  | { on: 'work' }
  | { on: 'user' }
  | { on: 'agent'; to: number }
  | { on: 'remote'; project: string }
  | { on: 'timer'; name: string; at: number }

export type WaitFacts = {
  working?: boolean
  messages: readonly {
    id?: number
    from: number | 'user' | 'remote'
    to: number | 'user' | 'remote'
    reply: boolean
    state: string
    remote?: { project: string }
  }[]
  automations?: readonly { name: string; nextAt?: number; subscribers: readonly number[] }[]
}

const sentIndex = new WeakMap<
  WaitFacts['messages'],
  {
    version: string
    from: Map<WaitFacts['messages'][number]['from'], WaitFacts['messages'][number][]>
  }
>()

const boardVersion = (messages: WaitFacts['messages']) =>
  `${messages.length}:${messages.at(-1)?.id}`

export function messagesFrom(messages: WaitFacts['messages'], id: number): WaitFacts['messages'] {
  const version = boardVersion(messages)
  let index = sentIndex.get(messages)
  if (index?.version !== version) {
    index = { version, from: new Map() }
    for (const message of messages) {
      const list = index.from.get(message.from)
      if (list) list.push(message)
      else index.from.set(message.from, [message])
    }
    sentIndex.set(messages, index)
  }
  return index.from.get(id) ?? []
}

export function waitedOn(id: number, messages: WaitFacts['messages']): number[] {
  const to = messages.flatMap((m) =>
    m.from === id && typeof m.to === 'number' && isOpen(m) ? [m.to] : [],
  )
  return [...new Set(to)]
}

export function waitsOn(id: number, facts: WaitFacts): Wait | undefined {
  if (facts.working) return { on: 'work' }
  const sent = messagesFrom(facts.messages, id)
  if (sent.some(openQuestion)) return { on: 'user' }
  const [agent] = waitedOn(id, sent)
  if (agent !== undefined) return { on: 'agent', to: agent }
  const remote = sent.find((m) => m.to === 'remote' && isOpen(m))
  if (remote?.remote) return { on: 'remote', project: remote.remote.project }
  const timer = facts.automations?.find((a) => a.nextAt !== undefined && a.subscribers.includes(id))
  if (timer?.nextAt !== undefined) return { on: 'timer', name: timer.name, at: timer.nextAt }
  return undefined
}
