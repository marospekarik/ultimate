import { expect, it } from 'vitest'
import { iconKey } from '../../mark-style.web.ts'

it('resolves a kebab-case icon name from the marks doc to its lucide module', async () => {
  expect(iconKey('shield-check')).toBe('ShieldCheck')
  const modules = import.meta.glob<{ default: unknown }>(
    '../../../../node_modules/@lucide/solid/dist/esm/icons/*.mjs',
  )
  const load = modules['../../../../node_modules/@lucide/solid/dist/esm/icons/shield-check.mjs']
  expect(typeof (await load()).default).toBe('function')
})
