/**
 * Models: the model and thinking pickers and provider logins in the composer, the `models.pin` point through which
 * a conversation whose model lost its login finds its definition's model, and the family backups a conversation moves
 * to when its provider's usage runs out. Core tier.
 */
import { defineDoc } from '@earendil-works/pi-durable'
import type { ConversationId, Tx } from '@earendil-works/pi-durable'
import { defineApi } from '../../shared/extension-api.ts'
import { FamilyDoc } from './refs.ts'
import { checkpointEvery } from '../../shared/checkpoint.ts'
export { LoginChanged } from './refs.ts'

/**
 * The family a conversation runs as (`FamilyDoc`): whoever configures a conversation from a definition writes it in the
 * same commit (`definitionFamily` in lib/agents.ts), the picker when it picks a family or a model, the fallback when it
 * switches the model. A fork starts with its source's.
 */
export const Family = defineDoc<{ name: string | null }>({
  kind: FamilyDoc.kind,
  checkpointWhen: checkpointEvery(100),
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({ name: null }),
})
export type PinService = {
  /** The model the definition conversation `id` runs as pins, read inside `tx`; undefined without one. */
  pin(tx: Tx, id: ConversationId): Promise<{ provider: string; modelId: string } | undefined>
}
/**
 * The extension point a conversation whose model lost its login asks for the model its agent definition pins, before
 * it falls back to the default model. Subagents provides it (it records which definition a conversation runs as).
 */
export const Pin = defineApi<PinService>()('models.pin')
export type UltimateService = {
  /** @ultimate's conversation, read inside `tx`; undefined before it exists. */
  id(tx: Tx): Promise<ConversationId | undefined>
}
/**
 * The extension point through which models finds @ultimate: it never moves @ultimate to a backup, and writes the
 * `models.limit` cards into its transcript. Subagents provides it (it records the standing agents).
 */
export const Ultimate = defineApi<UltimateService>()('models.ultimate')

export type BackupsService = {
  /**
   * Called inside the commit that handles a failed run of conversation `id` with `error`. Moves a conversation that
   * runs its family's model to the family's backup when the error is a usage limit (or a rate limit and the family
   * opts in), the backup has a login and its provider is not limited itself, and the conversation is not @ultimate.
   * Marks the provider limited in the same commit and checks it every 30 minutes until it answers. True when it moved;
   * the caller then continues the run.
   */
  switchOnFailure(tx: Tx, id: ConversationId, error: string): Promise<boolean>
}
/** Family backups on usage limits. */
export const Backups = defineApi<BackupsService>()('models.backups')
export const tier = 'core'
