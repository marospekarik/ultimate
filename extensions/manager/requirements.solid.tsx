import { createMemo, mapArray, Show } from 'solid-js'
import { Provided, useSystem } from '@/sdk/solid'
import type { InboxItem } from '../inbox/ui.solid.tsx'
import type { SystemInfo } from '../../shared/protocol.ts'
import { RequirementActions } from './points.web.ts'

type Unmet = SystemInfo['unmetRequirements'][number]

function Pane(props: { unmet: Unmet }) {
  return (
    <div class="flex flex-col gap-2.5">
      <p class="text-[13px] leading-relaxed text-foreground/90">
        This project's <span class="font-mono text-[12px]">.ultimate/settings.json</span> requires
        it. Put {props.unmet.name} {props.unmet.minimum} or newer in{' '}
        <span class="font-mono text-[12px]">~/.ultimate/extensions/{props.unmet.name}/</span>; it
        turns on at once.
      </p>
      <div class="flex gap-2">
        <Provided input={props.unmet} point={RequirementActions} />
      </div>
    </div>
  )
}

export function useRequirementItems() {
  const system = useSystem()
  const unmet = () => system()?.unmetRequirements ?? []
  const project = () => system()?.project.name ?? 'This project'
  const since = Date.now()
  const items = mapArray(
    () => unmet().map((entry) => entry.name),
    (name) => {
      const entry = createMemo(() => unmet().find((each) => each.name === name))
      const pane = <Show when={entry()}>{(current) => <Pane unmet={current()} />}</Show>
      return (): InboxItem | undefined => {
        const { minimum, version } = entry() ?? {}
        if (!minimum) return undefined
        const has = version ? `has ${version}` : "doesn't have it"
        return {
          key: `require:${name}`,
          at: since,
          tag: 'extension',
          title: `${project()} needs **${name}** ${minimum} or newer; this machine ${has}`,
          pane,
        }
      }
    },
  )
  return createMemo(() => items().flatMap((read) => read() ?? []))
}
