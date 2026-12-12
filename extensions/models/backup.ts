import { clampThinkingLevel } from '@earendil-works/pi-ai'
import { AgentDoc } from '@earendil-works/pi-durable'
import type { ExtensionHost } from '../../server/extensions.ts'
import { hasLogin } from '../../lib/agents.ts'
import { readFamilies } from '../../lib/families-settings.ts'
import { refName, refOf } from '../../lib/families.shared.ts'
import { usageLimit } from '../../lib/rate-limit.ts'
import { Family } from './api.ts'
import type { BackupsService } from './api.ts'
import { FallbackEntry } from './entries.shared.ts'
import type { Fallback } from './refs.ts'

export function backups(
  host: Pick<ExtensionHost, 'modelRuntime' | 'userHome' | 'projectRoot'>,
): BackupsService {
  return {
    async switchOnFailure(tx, id, error) {
      if (!usageLimit(error)) return false
      const family = (await tx.doc(Family, id)).name
      if (!family) return false
      const spec = (await readFamilies(host.userHome, host.projectRoot)).families[family]
      const primary = refOf(spec?.model)
      const backup = refOf(spec?.backup)
      const agent = await tx.doc(AgentDoc, id)
      if (
        !spec ||
        !primary ||
        !backup ||
        refName(backup) === refName(primary) ||
        agent.model?.provider !== primary.provider ||
        agent.model.modelId !== primary.modelId ||
        !hasLogin(host.modelRuntime.getAvailableSnapshot(), backup)
      )
        return false
      agent.model = backup
      ;(await tx.doc(Family, id)).name = null
      const model = host.modelRuntime.getModel(backup.provider, backup.modelId)
      const thinking = spec.thinking ?? agent.thinkingLevel
      if (model && thinking) agent.thinkingLevel = clampThinkingLevel(model, thinking)
      const data: Fallback = {
        from: refName(primary),
        to: refName(backup),
        reason: 'limit',
      }
      await tx.appendEntry(id, {
        kind: FallbackEntry.kind,
        data,
        model: [
          {
            role: 'user',
            content: `Model ${data.from} hit its usage limit; this conversation now runs on ${data.to}.`,
            timestamp: Date.now(),
          },
        ],
      })
      return true
    },
  }
}
