---
name: merge-upstream
description: Merge origin/main into this checkout's diverged main (the user pressed Update with @ultimate). Use in the merge branch @ultimate starts for it.
---

# Merge upstream into a diverged main

This checkout keeps commits of its own on `main` and has no push access to `origin`, so upstream arrives by merge.
**Update now** refuses a diverged clone and offers **Update with @ultimate**, which starts this branch
(`extensions/update/README.md`, "Updating with @ultimate").

## Keep your context small

Every model call rereads your whole context, so on a big merge the context you build, not the merge itself, is the
cost (#85440: 95 calls growing to 157k tokens took 17% of a Claude 5 h window).

- Get the overview from `git diff --stat` and `git log --oneline HEAD..origin/main`, then read only the conflict hunks
  (`git diff <file>` while it is unmerged). Never print whole diffs, whole files you don't edit, or whole logs.
- Cut command output to what decides your next step: `| tail -40` on installs and checks, failures only from tests
  (`pnpm test <path> 2>&1 | rg -n 'FAIL|Error|✗' | head -40`).
- A conflict that needs a port or a rewrite (a React facet to Solid, more than about 50 changed lines) goes to a
  `worker` with a brief: the file, upstream's change, our intent and the check to run. Read its diff and test run, not
  its whole transcript.
- Personal-extension checks in step 8 go to one worker together, reporting a table of errors and screenshots.

## Steps

1. Before the merge, check two risks with `git diff --stat HEAD...origin/main -- package.json patches/ bin/`:
   - **A Pi bump** (`@earendil-works/*` versions, renamed patches): read its commits for a schema migration. If one is
     one-way, stop and send @ultimate a decision before you submit. @ultimate backs up every active `state.sqlite`
     (`sqlite3 <db> ".backup <copy>"`, then `pragma integrity_check`) and names a deletion date. Pi 1.6.0 and 1.8.0
     both did this.
   - **A `bin/` change:** say it in the report. After the landing, @ultimate restarts the supervisor and the projects.
   - **A removed extension:** list them with `git diff --diff-filter=D --name-only HEAD...origin/main -- extensions/ | cut -d/ -f2 | sort -u`.
     Match each name against `~/.ultimate/settings.json` (`extensions.enable`) and the `tools:` of every agent definition
     in this clone's and the user's `agents/` folders, and in each project's `.ultimate/agents/`. If one matches, stop
     before submit and send @ultimate a `Decisions:` block. Put the evidence first: what uses it and what breaks. Then
     give the options (take the removal; keep it as a personal extension). Upstream removed `acp` and `antigravity`
     this way in 9857cee, and our reviewers broke.
     Then, in your worktree: `git fetch origin`, then `git merge origin/main`. Never rebase, reset, stash or force-push.
2. List the conflicts with `git diff --name-only --diff-filter=U`. For each, read both sides and the upstream commits
   that touched it (`git log --oneline HEAD..origin/main -- <file>`).
3. Resolve by intent, not by side:
   - **Upstream solved the same problem we solved locally** (for example its #116 against our person-wins families, or
     its push `sw.js` against our caching worker): take upstream's version, remove our now-dead code and every leftover
     reference to it (`rg` the names), and say what was dropped.
   - **Our feature does not exist upstream** (for example the lander's PR mode in `extensions/workspaces`): keep it and adapt it to
     upstream's new API, so both changes survive. Don't revive an API upstream removed.
   - **Moved files** (for example tests moving into `extensions/<name>/test/`): follow upstream's layout, carry our extra
     cases into the new place, and leave nothing behind at the old path.
   - **Upstream moved the file to Solid** (`*.solid.tsx`) and our edit conflicts: take upstream's file and move our
     behaviour into it (as #59784 did for login's `auth:changed` emit).
   - Before keeping any local edit in a file upstream changes, apply memory `shrink-local-diff`: drop the edit when
     upstream already covers the need, otherwise name it in the report as a candidate for an upstream PR.
4. Keep this checkout's local intent:
   - `.ultimate/settings.json`: model families hold colours only (models are per person); take upstream's lander
     checks and new keys. This machine's real lander checks, worker counts, time limits and `push: fork` live in
     `~/.ultimate/settings.json` `landers` (memory `landing-policy-load`): carry upstream's check commands over there.
   - `.ultimate/agents/coordinator.md` and the other files under `.ultimate/`.
5. Recheck every conflicted hunk against our local rules (`git diff` of each resolved file against `HEAD`): a side that
   looked redundant may carry one, such as the `!front` check #91729 dropped (a merge silently dropped our rules).
6. Upstream's `ultimate/no-comments` lint rejects comments in product code. Where our side carried a comment, say it in
   code (a name, a small function) instead of keeping or merely deleting the comment.
7. Run `pnpm install --frozen-lockfile` when the lockfile changed, `pnpm check`, and the tests of every file you
   resolved, fast and e2e (`pnpm test <path>`, `pnpm test:e2e <path>`). Before bisecting a failing test, run it on the
   clone's own `main` first: if it fails there too, it isn't the merge. Report it, or fix it in a separate branch
   (#102737 spent about 100 entries bisecting phone-width before finding it failed on main).
8. When the merge touches `web/`, `extensions/ui` or an SDK file, check every personal and project extension in the
   merged preview, because the clone's checks never build them (memory `solid-core-switch`): each facet in
   `~/.ultimate/extensions` and `.ultimate/extensions`. Treat an error chip, an Extensions-panel failure, a page error,
   `Minified React error` or `insertBefore` as a failure. Look at each on screen: the Docs surface and a `.md` link,
   the PRs list with its chip and fit marks, the rail with Plans, the agent-usage counts. Fix only what breaks, in
   the personal repo (commit and push, memory `personal-extensions-in-git`), and push it with this landing: Andrea's
   nightly sync pulls both (memory `andrea-setup`). Then `workspace submit`.
9. Report:
   - how each conflict was resolved, and what was dropped;
   - whether a restart is needed: diff against the sha the host runs (codemode `ultimate.system()`, `code.sha`), never
     against the merge base: `git diff --name-only <running sha> HEAD -- server shared patches pnpm-lock.yaml`. Any
     output means a restart; the same diff on `bin` means a human `pnpm start`. (#59114 compared against the base and
     claimed a restart it didn't need.)
   - the personal and project extensions you checked, and what you fixed in them.

## Setup errors right after a merge

While a landed merge reloads, the host can briefly report setup errors that are only an in-between state, such as
"Unknown field: skills" (agent definitions arriving before the code that reads them) or an extension failing with
"document is not defined" mid-reload. Recheck once after the restart or reload has settled; investigate only an error
that is still there.

## When the lander fails

Most failures here are 30 s timeouts of full-server tests under load, in files the merge didn't touch. Run those files
alone on your tip. A test that is near 30 s even alone gets fixed at its cause in its own test-only commit (split it,
or share one server between cases); never raise the timeout. Don't resubmit in a loop: report the numbers and the tip.
