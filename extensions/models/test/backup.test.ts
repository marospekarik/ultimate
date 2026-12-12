import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import {
  AgentDoc,
  configure,
  createRegistry,
  Harness,
  MemoryStorage,
} from '@earendil-works/pi-durable'
import { afterEach, expect, it } from 'vitest'
import { backups } from '../backup.ts'
import { Family } from '../api.ts'
import { readFamilies, writeFamilies } from '../../../lib/families-settings.ts'
import { saveFamilies } from '../families.ts'
import { createTestExtensionHost, removeTemps, temp } from '../../../test/helpers.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close()
  await removeTemps()
})

const primary = { provider: 'faux', modelId: 'faux-1' }
const backup = { provider: 'spare', modelId: 'spare-1' }
const limit = 'You have hit your weekly usage limit'

async function fixture() {
  const catalog = createModels()
  catalog.setProvider(fauxProvider().provider)
  catalog.setProvider(
    fauxProvider({
      provider: 'spare',
      api: 'spare',
      models: [{ id: 'spare-1' }],
    }).provider,
  )
  const userHome = await temp('ultimate-backup-')
  await writeFamilies(userHome, userHome, {
    families: { cloud: { model: 'faux/faux-1', backup: 'spare/spare-1' } },
  })
  const registry = createRegistry()
  const harness = await Harness.open(
    new MemoryStorage(),
    { models: catalog, registry, settings: { retry: { maxRetries: 0 } } },
    context,
  )
  const host = createTestExtensionHost({
    harness: () => harness,
    userHome,
    projectRoot: userHome,
    modelRuntime: {
      getAvailableSnapshot: () => catalog.getModels(),
      getModel: (provider: string, id: string) => catalog.getModel(provider, id),
      getProvider: (provider: string) => catalog.getProvider(provider),
    },
  })
  await harness.root(context, { agent: { model: primary } })
  cleanups.push(() => harness.close(context))
  const conversation = await harness.commit(async (tx) => {
    const id = (await tx.createConversation({ ownership: { kind: 'ownerless' } })).id
    await configure(tx, id, { model: primary })
    ;(await tx.doc(Family, id)).name = 'cloud'
    return id
  }, context)
  const fail = (error: string) =>
    harness.commit(async (tx) => {
      const moved = await backups(host).switchOnFailure(tx, conversation, error)
      return { moved, model: { ...(await tx.doc(AgentDoc, conversation)).model } }
    }, context)
  return { fail }
}

it('moves a family conversation to its backup on a usage limit, not on other errors', async () => {
  const { fail } = await fixture()
  expect(await fail('invalid model configuration')).toEqual({
    moved: false,
    model: primary,
  })
  expect(await fail(limit)).toEqual({ moved: true, model: backup })
  expect(await fail(limit)).toEqual({ moved: false, model: backup })
})

it('keeps a backup through a save', async () => {
  const userHome = await temp('ultimate-backup-save-')
  const host = createTestExtensionHost({
    userHome,
    projectRoot: userHome,
    projectSettings: async () => ({}),
    conversations: () => [],
    harness: () => ({ commit: async () => undefined }),
  })
  await saveFamilies(host, {
    families: {
      cloud: { model: 'faux/faux-1', color: 'sky', backup: 'spare/spare-1' },
    },
    assign: {},
    unpin: [],
  })
  expect((await readFamilies(userHome, userHome)).families.cloud).toMatchObject({
    backup: 'spare/spare-1',
  })
})
