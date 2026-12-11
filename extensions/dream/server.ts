import type { ConversationId, EntryId, Tx } from '@earendil-works/pi-durable'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { defineExtension, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { implementAction } from '../../lib/actions.ts'
import { inProcess, rebuiltOnOpen, meansNone, settled } from '../../lib/errors.shared.ts'
import {
  chapterFiles,
  chapterName,
  PENDING_CHAPTER,
  prepareChapterRequest,
  readChapters,
} from '../../lib/chapters.ts'
import type { ExtensionHost } from '../../server/extensions.ts'
import { CloudApi } from '../cloud/api.ts'
import { ConversationsApi } from '../conversations/api.ts'
import { Messages, MessagesApi } from '../messages/api.ts'
import { onCommit } from '../../lib/commits.ts'
import { UiState } from '../../shared/ui-state.ts'
import { hold, release } from '../../lib/harness-hold.ts'
import { Standing, Started as StandingStarted } from '../subagents/api.ts'
import { Fired, Hold } from '../automations/api.ts'
import { Branched } from '../lineage/api.ts'
import {
  AsleepAction,
  ChaptersAction,
  DisarmAction,
  DismissAction,
  LaterAction,
  ParkAction,
  PrepareAction,
  ReadyAction,
  SkipAction,
  StartAction,
  StatsAction,
  SwitchAction,
} from './refs.ts'
import type { Ask, Prepared, RequestedEntry, Sleep, ToolStats } from './refs.ts'
import { Next } from './next.ts'
import { askWaits } from './types.shared.ts'
import { DreamApi } from './api.ts'
import {
  applySeed,
  buildSeed,
  openConversations,
  openQuestions,
  SeedState,
  uncarried,
  unmentioned,
  writeSeed,
} from './seed.ts'
import type { Automation } from '../automations/types.shared.ts'
import { BuiltInDoc, builtInOf, DREAM_ASK, ensureAutomation, fired, PauseDoc } from './built-ins.ts'

export { Next }
export const docs = [Next, SeedState, BuiltInDoc, PauseDoc]
export const userActions = ['ready', 'dismiss', 'disarm', 'asleep', 'switch', 'later', 'skip']

const REQUEST_LOOKBACK_ENTRIES = 200

export async function requestOf(tx: Tx, ultimate: ConversationId, call: EntryId) {
  const page = await tx.scanEntries(
    { conversationId: ultimate, maxEntryId: call },
    REQUEST_LOOKBACK_ENTRIES,
  )
  for (const entry of page.items) {
    if (entry.kind === 'dream.requested') return entry.id
    const message = entry.model?.at(-1)
    const previousTurnFinished =
      entry.id !== call &&
      message?.role === 'assistant' &&
      !['toolUse', 'error', 'aborted'].includes(message.stopReason)
    if (previousTurnFinished) return undefined
  }
  return undefined
}

export async function branched(
  tx: Tx,
  { id, by, call, at }: { id: ConversationId; by?: number; call?: EntryId; at: number },
) {
  const ultimate = (await tx.doc(Standing, ROOT_CONVERSATION_ID)).ultimate
  if (ultimate === undefined || by !== ultimate || call === undefined) return
  const requested = await requestOf(tx, ultimate, call)
  const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
  if (requested === undefined || requested <= (doc.dream?.requested ?? 0)) return
  doc.dream = { branch: id, requested, at }
  delete doc.ask
  if (doc.armed?.branch === undefined) {
    if (doc.armed) doc.armed.branch = id
  } else delete doc.armed
}

const LEARNED_LINES = 3
const SCRIPT_ERROR = 'Script error:'
const LINE_CHARS = 200
export const HANDOFF_CHARS = 12_000

const detachOverlay = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const fields = (args: unknown) =>
  args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
const text = (value: unknown, name: string, max: number) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be nonempty text`)
  if (value.trim().length > max) throw new Error(`${name} must be at most ${max} characters`)
  return value.trim()
}

export function prepare(args: unknown, now: number): Prepared {
  const input = fields(args)
  if (!Array.isArray(input.learned) || input.learned.length !== LEARNED_LINES)
    throw new Error(`learned must be an array of ${LEARNED_LINES} strings`)
  return {
    chapter: chapterName(input.chapter),
    learned: input.learned.map((line, index) => text(line, `learned[${index}]`, LINE_CHARS)),
    handoff: text(input.handoff, 'handoff', HANDOFF_CHARS),
    at: now,
  }
}

export function toolStats(database: string, enabled: readonly string[]): ToolStats {
  if (!existsSync(database))
    return { calls: 0, tools: [], unused: [...enabled].toSorted(), errors: [] }
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    const window = db
      .prepare("SELECT min(at) AS since, count(*) AS calls FROM calls WHERE kind = 'tool'")
      .get() as { since: number | null; calls: number }
    const tools = (
      db
        .prepare(
          "SELECT name, count(*) AS calls, sum(ok = 0) AS failed, avg(ms) AS avgMs FROM calls WHERE kind = 'tool' GROUP BY name ORDER BY calls DESC, name",
        )
        .all() as { name: string; calls: number; failed: number; avgMs: number }[]
    ).map((row) => ({ ...row, avgMs: Math.round(row.avgMs) }))
    const failures = `SELECT name, conversation, entry, at, substr(error, max(instr(error, :script), 1), 160) AS error FROM calls WHERE kind = 'tool' AND ok = 0`
    const groups = db
      .prepare(
        `SELECT name, error, count(*) AS count FROM (${failures}) GROUP BY name, error ORDER BY count DESC, name LIMIT 20`,
      )
      .all({ script: SCRIPT_ERROR }) as { name: string; error: string; count: number }[]
    const sample = db.prepare(
      `SELECT conversation, entry FROM (${failures}) WHERE name = :name AND error = :error ORDER BY at DESC LIMIT 2`,
    )
    const errors = groups.map((group) => ({
      ...group,
      examples: (
        sample.all({ script: SCRIPT_ERROR, name: group.name, error: group.error }) as {
          conversation: ConversationId | null
          entry: number | null
        }[]
      ).map((row) => ({
        at: `#${row.conversation ?? '?'}${row.entry === null ? '' : `/${row.entry}`}`,
      })),
    }))
    const used = new Set(tools.map((tool) => tool.name))
    return {
      ...(window.since === null ? {} : { since: window.since }),
      calls: window.calls,
      tools,
      unused: enabled.filter((name) => !used.has(name)).toSorted(),
      errors,
    }
  } finally {
    db.close()
  }
}

const reloadStableChapterChangeLock = (host: ExtensionHost) =>
  host.resource('dream.switching', (): { busy: boolean; harness?: object } => ({ busy: false }))

async function withChapterChangeLock<T>(host: ExtensionHost, run: () => Promise<T>) {
  const state = reloadStableChapterChangeLock(host)
  if (state.busy) throw new Error('A chapter change is already running')
  state.busy = true
  try {
    return await run()
  } finally {
    state.busy = false
  }
}

async function busyNow(host: ExtensionHost) {
  const { tasks } = await host.harness().inspect(context)
  const live = new Set(
    tasks.flatMap(({ record }) => (record.background ? [] : [record.conversationId])),
  )
  const titles = new Map(host.conversations().map((item) => [item.id, item.title]))
  return [...live]
    .toSorted((a, b) => a - b)
    .map((id) => ({ id, title: titles.get(id) ?? `#${id}` }))
}

async function requireNoWorkParkedBySwitch(host: ExtensionHost) {
  const busy = await busyNow(host)
  if (busy.length)
    throw new Error(
      `Wait for these to finish before switching chapters: ${busy.map((item) => `#${item.id} ${item.title}`).join(', ')}`,
    )
}

async function finalBackup(host: ExtensionHost): Promise<NonNullable<Sleep['backup']>> {
  const cloud = host.want(CloudApi)
  const status = await cloud?.status()
  if (status === 'on') return { id: (await cloud!.backup()).id }
  return {
    skipped:
      status === undefined
        ? 'Cloud extension is not enabled'
        : status === 'off'
          ? 'Cloud backups are off'
          : status === 'satellite'
            ? 'This machine is a satellite and never backs up'
            : 'Project has no GitHub origin; cloud backup is local-only',
  }
}

export async function firstBackup(host: ExtensionHost) {
  const cloud = host.want(CloudApi)
  if ((await cloud?.status()) !== 'on' || (await cloud!.lastBackup())) return
  await cloud!.backup().catch(meansNone)
}

async function restartChapter(
  host: ExtensionHost,
  name: string,
  backupBeforeRestart?: () => Promise<unknown>,
): Promise<never> {
  const writePendingChapter = prepareChapterRequest(host.home, name, process.pid)
  let held: ReturnType<ExtensionHost['harness']> | undefined
  try {
    await backupBeforeRestart?.()
    throw new Error(
      await host.restart(async () => {
        await requireNoWorkParkedBySwitch(host)
        held = host.harness()
        hold(host, 'chapter switch')
        await writePendingChapter()
      }),
    )
  } finally {
    await rm(join(host.home, PENDING_CHAPTER), { force: true })
    if (held && held === host.harness()) release(host, 'chapter switch')
  }
}

async function settleSleep(host: ExtensionHost) {
  const state = reloadStableChapterChangeLock(host)
  const harness = host.harness()
  const facetReloadDuringSameHarness = state.harness === harness
  if (facetReloadDuringSameHarness) return
  state.harness = harness
  state.busy = false
  const { chapters } = await readChapters(host.home)
  await harness.commit(async (tx) => {
    const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
    const sleep = doc.sleep
    if (!sleep || sleep.phase === 'asleep' || sleep.phase === 'failed') return
    const switched = sleep.phase === 'switching' && chapters.some((c) => c.name === sleep.chapter)
    doc.sleep = switched
      ? { ...sleep, phase: 'asleep', at: Date.now() }
      : {
          ...sleep,
          phase: 'failed',
          error:
            sleep.phase === 'switching'
              ? 'The restart into the new chapter failed'
              : 'A restart stopped Fall asleep before the switch; nothing moved',
          at: Date.now(),
        }
  }, context)
}

async function fallAsleep(host: ExtensionHost, input: { name?: unknown }) {
  const chapters = await readChapters(host.home)
  await requireNoWorkParkedBySwitch(host)
  const { prepared, name } = await host.harness().commit(async (tx) => {
    const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
    if (!doc.prepared)
      throw new Error('Nothing is prepared: @ultimate prepares the next chapter first')
    const chapter = chapterName(input.name ?? doc.prepared.chapter)
    if (chapters.chapters.some((item) => item.name === chapter))
      throw new Error(`Chapter ${chapter} already exists; use switch instead`)
    doc.sleep = { chapter, phase: 'seeding', at: Date.now() }
    delete doc.armed
    return { prepared: detachOverlay(doc.prepared), name: chapter }
  }, context)
  const progress = (change: Partial<Sleep>) =>
    host.harness().commit(async (tx) => {
      const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
      doc.sleep = { ...doc.sleep!, ...change, at: Date.now() }
      return detachOverlay(doc.sleep)
    }, context)
  try {
    const seed = await buildSeed(host, prepared)
    await progress({ phase: 'backing up' })
    await progress({ backup: await finalBackup(host) })
    await requireNoWorkParkedBySwitch(host)
    await progress({ phase: 'switching' })
    await writeSeed(chapterFiles(host.home, name).dir, seed)
    return await restartChapter(host, name)
  } catch (error) {
    return { sleep: await progress({ phase: 'failed', error: String(error) }) }
  }
}

async function ultimateOf(host: ExtensionHost) {
  const ultimate = (await host.harness().snapshot(Standing, ROOT_CONVERSATION_ID, context))
    ?.ultimate
  if (ultimate === undefined) throw new Error('@ultimate has no conversation yet')
  return (await host.harness().conversation(ultimate, context))!
}

function resetPreparationSleep(doc: { sleep?: Sleep }) {
  delete doc.sleep
}

const ARMED_TEXT =
  ' They pressed it as Dream and fall asleep: follow "Dream and fall asleep" in the same file. Start no branch for the proposals they approve; they start in the next chapter from your handover.'

function startText(ask: Ask | undefined, agent: boolean, sleep: boolean) {
  const who = agent
    ? 'You pressed Start on the dream ask.'
    : ask
      ? 'The user pressed Start on the dream ask.'
      : sleep
        ? 'The user pressed Dream and fall asleep.'
        : 'The user pressed Dream.'
  const armed = sleep ? ARMED_TEXT : ''
  if (!ask?.handoff) return `${who} ${DREAM_ASK}${armed}`
  return `${who} Dream now: follow "For @ultimate" in the clone's extensions/dream/DREAM.md, starting from the handoff you parked ${new Date(ask.parked!).toISOString()} (below). Add what changed since, and start the dream branch with it in its prompt in this turn. If a dream branch is already running, say so in one line and do nothing else.${armed}\n\nParked handoff:\n${ask.handoff}`
}

async function askToPrepare(host: ExtensionHost, armed: boolean) {
  const ultimate = await ultimateOf(host)
  const asked = await host.harness().commit(async (tx) => {
    const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
    if (!doc.dream) throw new Error('No dream to wake from: start one with Dream')
    if (doc.prepared && doc.prepared.at > doc.dream.at)
      throw new Error(`Chapter ${doc.prepared.chapter} is already prepared`)
    if (armed && (doc.armed?.branch !== doc.dream.branch || doc.dream.asked)) return undefined
    const at = Date.now()
    doc.dream.asked = at
    delete doc.dream.dismissed
    const branch = doc.dream.branch
    await ultimate.admit(tx, {
      type: 'input',
      requestId: `dream.ready:${at}`,
      content: armed
        ? `Dream #${branch} is done and the user pressed Dream and fall asleep before it. Follow "Prepare the fresh chapter" in the clone's extensions/dream/DREAM.md and call prepare now; put the proposals they approved under "Start these as branches" in the handoff. Dream falls asleep by itself once nothing runs, so finish this turn without starting work.`
        : `The user pressed Fall asleep after dream #${branch}. Follow "Prepare the fresh chapter" in the clone's extensions/dream/DREAM.md and call prepare now: the Fall asleep card it puts up is what the user waits for. Name in the handoff any branch still running or waiting on an answer.`,
      entry: { kind: 'dream.ready', data: { branch, ...(armed ? { armed: true } : {}) } },
      whenBusy: 'followUp',
    })
    return at
  }, context)
  if (asked !== undefined) host.harness().resume()
  return asked
}

const RUNNING: readonly Sleep['phase'][] = ['seeding', 'backing up', 'switching']

export async function advanceArmed(host: ExtensionHost) {
  const doc = await host.harness().snapshot(Next, ROOT_CONVERSATION_ID, context)
  const { armed, dream: latest, prepared, sleep } = doc ?? {}
  if (!armed?.branch || !latest || latest.branch !== armed.branch) return
  if (sleep && RUNNING.includes(sleep.phase)) return
  const concluded = await host.need(ConversationsApi).concluded(context)
  if (!concluded.has(latest.branch)) return
  const open = await host.need(MessagesApi).openQuestions(context)
  if (open.some((question) => question.conversation === latest.branch)) return
  const preparedAfterDream = prepared && prepared.at > latest.at
  if (!preparedAfterDream) {
    if (!latest.asked) await askToPrepare(host, true)
    return
  }
  if ((await busyNow(host)).length || reloadStableChapterChangeLock(host).busy) return
  try {
    await withChapterChangeLock(host, () => fallAsleep(host, {}))
  } catch (error) {
    if ((await busyNow(host)).length) return
    await host.harness().commit(async (tx) => {
      const next = await tx.doc(Next, ROOT_CONVERSATION_ID)
      delete next.armed
      next.sleep = {
        chapter: prepared.chapter,
        phase: 'failed',
        error: String(error),
        at: Date.now(),
      }
    }, context)
  }
}

const ARMED_INPUTS = new Set([
  Next.definition.kind,
  UiState.definition.kind,
  Messages.definition.kind,
])

function watchArmed(host: ExtensionHost) {
  const state = { running: false, again: false }
  const run = async (): Promise<void> => {
    if (state.running) {
      state.again = true
      return
    }
    state.running = true
    try {
      do {
        state.again = false
        await advanceArmed(host)
      } while (state.again)
    } finally {
      state.running = false
    }
  }
  const check = () =>
    inProcess(
      'each commit and each open checks the armed dream again',
      run().catch((error: unknown) => host.notice(`Dream and fall asleep: ${String(error)}`)),
    )
  const stop = onCommit(host.harness(), (publication) => {
    if (
      publication.changes.some(
        (change) =>
          change.type === 'task' ||
          (change.type === 'document' && ARMED_INPUTS.has(change.record.kind)),
      )
    )
      check()
  })
  check()
  return stop
}

async function openAsk(tx: Tx) {
  const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
  if (!doc.ask) throw new Error('No dream ask is open')
  return doc
}

export const actions = {
  chapters: implementAction(ChaptersAction, async (_args, { host }) => {
    const { active, chapters } = await readChapters(host.home)
    return {
      active,
      number: chapters.findIndex((item) => item.name === active) + 1,
      newest: chapters.at(-1)!.name,
      chapters: chapters.map((item, index) => ({ ...item, number: index + 1 })),
    }
  }),
  switch: implementAction(SwitchAction, async (args, { host }) =>
    withChapterChangeLock(host, async () => {
      const name = chapterName(fields(args).chapter)
      const chapters = await readChapters(host.home)
      if (name === chapters.active) throw new Error(`Chapter ${name} is already active`)
      if (!chapters.chapters.some((item) => item.name === name))
        throw new Error(`Unknown chapter ${name}`)
      await requireNoWorkParkedBySwitch(host)
      return restartChapter(host, name, () => finalBackup(host))
    }),
  ),
  asleep: implementAction(AsleepAction, async (args, { host }) =>
    withChapterChangeLock(host, () => fallAsleep(host, fields(args))),
  ),
  start: implementAction(StartAction, async (args, { host, by }) => {
    const ultimate = await ultimateOf(host)
    const agent = by.source === 'agent'
    const sleep = fields(args).sleep === true
    if (agent && sleep) throw new Error('Only the user arms Dream and fall asleep')
    const concluded = sleep ? await host.need(ConversationsApi).concluded(context) : undefined
    await host.harness().commit(async (tx) => {
      const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
      const ask = doc.ask ? detachOverlay(doc.ask) : undefined
      delete doc.ask
      if (sleep) {
        const running =
          doc.dream && !concluded!.has(doc.dream.branch) ? doc.dream.branch : undefined
        doc.armed = { at: Date.now(), ...(running === undefined ? {} : { branch: running }) }
      }
      const data: RequestedEntry = {
        ...(ask ? { automation: ask.automation } : {}),
        ...(agent ? { agent: true as const } : {}),
        ...(sleep ? { sleep: true as const } : {}),
      }
      await ultimate.admit(tx, {
        type: 'input',
        requestId: `dream.requested:${Date.now()}`,
        content: startText(ask, agent, sleep),
        entry: { kind: 'dream.requested', data },
        whenBusy: 'followUp',
      })
    }, context)
    host.harness().resume()
    return { requested: true as const }
  }),
  park: implementAction(ParkAction, async (args, { host }) =>
    host.harness().commit(async (tx) => {
      const doc = await openAsk(tx)
      const parked = Date.now()
      doc.ask!.handoff = text(fields(args).handoff, 'handoff', HANDOFF_CHARS)
      doc.ask!.parked = parked
      return { parked }
    }, context),
  ),
  later: implementAction(LaterAction, async (args, { host }) =>
    host.harness().commit(async (tx) => {
      const input = fields(args)
      const snooze =
        input.idle === true
          ? { idle: true as const }
          : typeof input.until === 'number' && Number.isFinite(input.until)
            ? { until: input.until }
            : undefined
      if (!snooze) throw new Error('later takes { until } in epoch ms or { idle: true }')
      ;(await openAsk(tx)).ask!.snooze = snooze
      return snooze
    }, context),
  ),
  skip: implementAction(SkipAction, async (_args, { host }) =>
    host.harness().commit(async (tx) => {
      delete (await openAsk(tx)).ask
      return { skipped: true as const }
    }, context),
  ),
  ready: implementAction(ReadyAction, async (_args, { host }) => ({
    asked: (await askToPrepare(host, false))!,
  })),
  dismiss: implementAction(DismissAction, async (_args, { host }) => {
    await host.harness().commit(async (tx) => {
      const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
      if (doc.dream) doc.dream.dismissed = true
      delete doc.armed
    }, context)
    return { dismissed: true as const }
  }),
  disarm: implementAction(DisarmAction, async (_args, { host }) => {
    await host.harness().commit(async (tx) => {
      delete (await tx.doc(Next, ROOT_CONVERSATION_ID)).armed
    }, context)
    return { armed: false as const }
  }),
  prepare: implementAction(PrepareAction, async (args, { host }) => {
    const ultimate = await ultimateOf(host)
    const automations = (await host.invoke(
      'automations',
      'list',
      null,
      new AbortController().signal,
    )) as Automation[]
    const prepared = await host.harness().commit(async (tx) => {
      const doc = await tx.doc(Next, ROOT_CONVERSATION_ID)
      if (doc.sleep && !['asleep', 'failed'].includes(doc.sleep.phase))
        throw new Error(`Falling asleep is under way (${doc.sleep.phase})`)
      doc.prepared = prepare(args, Date.now())
      resetPreparationSleep(doc)
      const missing = unmentioned(
        doc.prepared.handoff,
        await openConversations(host, tx),
        await openQuestions(tx),
        ultimate.id,
      )
      const stranded = await uncarried(tx, automations)
      await ultimate.admit(tx, {
        type: 'write',
        requestId: `dream.prepared:${doc.prepared.at}`,
        entry: {
          kind: 'dream.prepared',
          data: { at: doc.prepared.at },
          model: [
            {
              role: 'user',
              content: `${
                doc.armed
                  ? `You prepared Chapter ${doc.prepared.chapter}; the user pressed Dream and fall asleep, so dream falls asleep into it by itself once nothing runs. Start nothing now, and never call asleep yourself.`
                  : `You prepared Chapter ${doc.prepared.chapter}; the Fall asleep card above shows it to the user, who taps Fall asleep. Never call asleep yourself.`
              }${missing.length ? ` The handoff does not name this open work: ${missing.join('; ')}. Say in it what each needs, or conclude it, then prepare again.` : ''}${stranded.length ? ` These automations do not carry over by themselves, so the new chapter only gets a to-do to recreate each: ${stranded.join('; ')}. Give one a prompt or an @name subscriber now if it should carry, or say in the handoff what it is for.` : ''}`,
              timestamp: Date.now(),
            },
          ],
        },
      })
      return { ...detachOverlay(doc.prepared), unmentioned: missing, uncarried: stranded }
    }, context)
    host.harness().resume()
    return prepared
  }),
  stats: implementAction(StatsAction, (_args, { host }) =>
    toolStats(
      host.chapter.trace,
      host
        .extensions()
        .filter((item) => item.enabled)
        .flatMap((item) => item.server?.tools.map((tool) => tool.name) ?? []),
    ),
  ),
}

export default function dream(host: ExtensionHost) {
  const reloadStableCreationQueue = host.resource('dream.after-compaction', () => ({
    last: Promise.resolve(),
  }))
  const initializeWithOwnCommit = () => {
    const run = reloadStableCreationQueue.last.then(() => ensureAutomation(host))
    reloadStableCreationQueue.last = settled(run)
    return run.catch((error: unknown) => host.notice(`Dream automations: ${String(error)}`))
  }
  const backupInBackground = () => {
    rebuiltOnOpen(
      'each open of a seeded chapter checks for its first backup again',
      firstBackup(host).catch((error: unknown) => host.notice(`Chapter backup: ${String(error)}`)),
    )
  }
  host.onOpen(async (opened) => {
    await settleSleep(host)
    if (await applySeed(host)) backupInBackground()
    await initializeWithOwnCommit()
    opened.defer(watchArmed(host))
  })
  host.react(
    'ultimate-started',
    [StandingStarted],
    (_tx, { data }) => {
      if (data.kind === 'standing' && data.agent === 'ultimate')
        rebuiltOnOpen(
          'open ensures the built-in dream automations again',
          initializeWithOwnCommit().catch((error: unknown) => host.notice(String(error))),
        )
    },
    { from: 'now' },
  )
  host.react('requested', [Fired], (tx, { data }) => fired(host, tx, data.id, data.fire), {
    from: 'now',
  })
  host.implement(Hold, {
    held: async (tx, id) => {
      const next = await tx.doc(Next, ROOT_CONVERSATION_ID)
      const dreaming =
        !!next.dream &&
        !next.dream.dismissed &&
        !(await host.need(ConversationsApi).concludedIn(tx)).has(next.dream.branch)
      return (dreaming || !!next.prepared || !!next.ask) && !!(await builtInOf(tx, id))
    },
  })
  host.implement(DreamApi, {
    waiting: async (ctx) => {
      const ask = (await host.harness().snapshot(Next, ROOT_CONVERSATION_ID, ctx))?.ask
      const ultimate = (await host.harness().snapshot(Standing, ROOT_CONVERSATION_ID, ctx))
        ?.ultimate
      const othersRunning = host
        .conversations()
        .filter((item) => item.busy && item.id !== ultimate).length
      return askWaits(ask, othersRunning, Date.now()) ? 1 : 0
    },
  })
  host.react('dream-branch', [Branched], (tx, event) =>
    branched(tx, {
      id: event.data.id,
      by: event.context?.conversationId,
      call: event.context?.entryId,
      at: Date.parse(event.at),
    }),
  )
  return defineExtension({ name: 'dream' })
}
