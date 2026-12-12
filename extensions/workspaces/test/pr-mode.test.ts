import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { landerSettings } from '../lander.ts'
import { decidePolls, parsePr, quoteMentions } from '../pr.ts'

const settings = (lander: unknown, userHome = join(tmpdir(), 'no-user-home')) =>
  landerSettings({
    userHome,
    projectRoot: '/project',
    projectSettings: async () => ({ lander }) as never,
  })

it('reads lander.pr next to checks', async () => {
  expect(
    await settings({ checks: ['pnpm check'], pr: { remote: 'origin', base: 'main' } }),
  ).toEqual({ checks: [{ command: 'pnpm check' }], pr: { remote: 'origin', base: 'main' } })
  expect((await settings({})).pr).toBeUndefined()
})

it('refuses lander.pr with lander.push and a malformed pr, naming the fix', async () => {
  await expect(
    settings({ push: 'origin', pr: { remote: 'origin', base: 'main' } }),
  ).rejects.toThrow('lander.pr and lander.push cannot both be set')
  await expect(settings({ pr: 'origin' })).rejects.toThrow('lander.pr must be { "remote"')
  expect(() => parsePr({ remote: 'origin' })).toThrow('"base": <branch name>')
})

it('lets a landers entry set pr for this project', async () => {
  const userHome = await mkdtemp(join(tmpdir(), 'lander-user-'))
  try {
    await mkdir(join(userHome, '.ultimate'))
    await writeFile(
      join(userHome, '.ultimate/settings.json'),
      JSON.stringify({ landers: { '/project': { pr: { remote: 'fork', base: 'dev' } } } }),
    )
    expect((await settings({ checks: [] }, userHome)).pr).toEqual({ remote: 'fork', base: 'dev' })
  } finally {
    await rm(userHome, { recursive: true })
  }
})

it('maps polled PR states to outcomes; an unknown or failed poll keeps waiting', () => {
  expect(
    decidePolls([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], {
      a: 'MERGED',
      b: 'CLOSED',
      c: 'OPEN',
    }),
  ).toEqual({ merged: ['a'], closed: ['b'], waiting: ['c', 'd'] })
})

it('quotes @mentions in PR text outside code spans', () => {
  expect(quoteMentions('ping @ultimate and `@x`')).toBe('ping `@ultimate` and `@x`')
})
