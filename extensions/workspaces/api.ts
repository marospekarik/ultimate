/**
 * Workspaces: isolated Git worktrees for conversations and the lander that merges them into their target branch.
 * Other extensions create, look up, land and discard a conversation's worktree through this service.
 */
import type { Context } from '@earendil-works/chord/context'
import type {
  ConversationHandle,
  ConversationId,
  InputSubmissionDraft,
  Tx,
} from '@earendil-works/pi-durable'
import { defineApi } from '../../shared/extension-api.ts'
import type { git } from '../../lib/git.ts'
import type { Workspaces, workspaces } from './workspaces.ts'

type Implementation = ReturnType<typeof workspaces>

export type WorkspaceService = {
  /** Run writes to one source checkout one at a time: the queue the lander's own fast-forwards hold. */
  serialize<T>(source: string, operation: () => Promise<T>): Promise<T>
  /** The worktree of conversation `id` (path, branch, target, state), or undefined when it has none. */
  get: Implementation['get']
  /** Give conversation `id` a new worktree of `cwd`'s repository inside `tx`; throws when `cwd` cannot be isolated. */
  create: Implementation['create']
  /** Wait for an isolated conversation's checkout to be ready. */
  ready: Implementation['ready']
  /** Fast-forward the worktree of `id`'s owner to the worktree tip of subagent `id`; returns what landed. */
  land: Implementation['land']
  /** Remove the worktree of `id` without landing it. */
  discard: Implementation['discard']
  /** Free the worktrees of concluded conversations `ids` and their descendants; returns the ones kept (busy, unlanded). */
  release: Implementation['release']
  /**
   * After a run of `id` ends, while `current(tx)` holds (no newer run took over): a branch that landed while busy is
   * concluded now when nothing is under way; when only its own work (a reply, a subagent, a notify, a background command) remains, its starter
   * wakes once with a `workspaces.still-open` input. A new run or queued input defers to that run's end.
   */
  settleLanded: Implementation['settleLanded']
  /** Run `git` with `args` in a directory; rejects with Git's message. Use it instead of spawning Git yourself. */
  git: typeof git
  /** The worktree index document (`ultimate.workspaces` on the root), for reads inside a transaction. */
  doc: typeof Workspaces
  /** Inside `tx`, check for a queue entry for `id` or a nonterminal lander in its `report` phase for `id`. */
  landingPending(tx: Tx, id: ConversationId): Promise<boolean>
  /** In `tx`, list the result IDs whose live lander still has a concluding card to admit. */
  pendingLandingCards(tx: Tx): Promise<string[]>
  /** The remote the lander pushes the target branch to, from the user's `landers` settings; undefined when none or in a preview. */
  pushRemote(): Promise<string | undefined>
  /** In `tx`, the lander's open pull requests (queue entries in state `pr`), detached, for a new chapter to carry. */
  openPullRequests: Implementation['openPullRequests']
  /**
   * In `tx`, queue open pull requests read from chapter `chapter` and keep polling them here; their outcome goes to
   * `to` as an input, since their branches stay in that chapter. Entries already queued are skipped. It writes only
   * the index document; call `pollCarried` after the commit to start their lander.
   */
  carryPullRequests: Implementation['carryPullRequests']
  /** Stand the project's lander and start it for queued entries that have none, such as carried pull requests. */
  pollCarried: Implementation['pollCarried']
  /** Make the project folder a Git repository with a first commit, so worktrees and landing work. */
  setupGit(): Promise<void>
}
/** Worktrees and landing; core, so `need` it. */
export const WorkspacesApi = defineApi<WorkspaceService>()('workspaces')

export {
  CheckRan,
  SubmissionFailed,
  SubmissionQueued,
  SubmissionLanded,
  LanderReportEntry,
} from './refs.ts'
export type { LandedData } from './refs.ts'
export type BranchesService = {
  /** The conversation that started branch `id`, which hears that its submission landed. */
  starter(id: ConversationId, ctx: Context): Promise<ConversationId | undefined>
  /** Inside `tx`: whether branch `id` has work of its own that will wake it again, so a landing leaves it open. */
  working(tx: Tx, id: ConversationId): Promise<boolean>
  /** Reserve a landing card for the branch's owned requests in the transaction that concludes it. */
  reserveLanding(tx: Tx, id: ConversationId, result: string): Promise<void>
  /** Retire the reservation for a landing card that will not be admitted. */
  retireLanding(tx: Tx, result: string): Promise<void>
  /** Replace the branch's reservation with the landing card's submission in the admission transaction. */
  submitLanding(
    tx: Tx,
    to: ConversationHandle,
    input: InputSubmissionDraft,
    id: ConversationId,
    result: string,
  ): Promise<void>
}
/** What a landing asks about the branch it landed; messages provides it. `want` it. */
export const Branches = defineApi<BranchesService>()('workspaces.branches')
export const tier = 'core'
