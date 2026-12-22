import type { JSX } from '@solidjs/web'
import { definePoint } from '../../web/src/sdk/types.ts'

export const ExtensionDetails = definePoint<{ name: string }, JSX.Element>(
  'manager.extension-details',
)

export const RequirementActions = definePoint<
  { name: string; minimum: string; version?: string },
  JSX.Element
>('manager.requirement-actions')
