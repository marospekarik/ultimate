import { defineWebExtension, provide } from '@/sdk/solid'
import { InboxItems } from '../inbox/ui.solid.tsx'
import { openSettings, settingsSection } from '../settings/ui.solid.tsx'
import { ExtensionsPanel, ExtensionsSummary } from './panel.solid.tsx'
import { useRequirementItems } from './requirements.solid.tsx'

export default defineWebExtension({
  provides: [
    provide(InboxItems, useRequirementItems),
    settingsSection({
      id: 'extensions',
      title: 'Extensions',
      order: 30,
      summary: ExtensionsSummary,
      body: ExtensionsPanel,
    }),
  ],
  commands: [
    {
      id: 'manager.open',
      title: 'Extensions…',
      opens: true,
      run: () => openSettings('extensions'),
    },
  ],
})
