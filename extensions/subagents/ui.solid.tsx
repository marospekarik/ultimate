/** Subagents for other extensions' browser code: a child's name, its source, and opening the primary standing agent. */
import { api, writerNow, writingAs } from '@/sdk/solid'
import type { UltimateActions } from '@/sdk/solid'
import { moveDefinition } from './definitions.solid.tsx'
import { DefinitionsAction, StandingAction } from './refs.ts'

/** A child's label, the model it started on, and a wand if it was made without a definition. */
export { RunName } from './run-name.solid.tsx'
/** Show the conversation a message or report came from, or the one it went to. */
export { openAgentSource } from './run-name.solid.tsx'
export {
  DefinitionAction,
  DefinitionsAction,
  InstructionEntry,
  ReportEntry,
  RunsDoc,
  StandingAction,
  StandingDoc,
} from './refs.ts'

/**
 * A quiet mark another extension shows at the end of an agent definition's row in the Agents panel (`name` is the
 * definition's name), before its move menu. Provide it as `island(C)`.
 */
export { AgentMark } from './points.web.ts'

/**
 * Move agent definition `name` to model family `family`, as the Agents panel does: an overlay for a built-in, saved by
 * whoever is writing. Resolves to the file it wrote.
 */
export async function moveAgent(name: string, family: string) {
  return moveDefinition(name, family, await api.action(DefinitionsAction, null))
}

/** Open the primary agent's standing conversation on the Agent surface. */
export async function talkToUltimate(
  actions: Pick<UltimateActions, 'switchConversation' | 'showSurface'>,
) {
  const who = writerNow()
  const id = await api.action(StandingAction, { name: 'ultimate' })
  writingAs(who, () => {
    actions.switchConversation(id)
    actions.showSurface('agent')
  })
}
