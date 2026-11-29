---
name: coordinator
description: Coordinates one feature for @ultimate (Claude Code Sonnet 5.5, high thinking)
family: lead
addTools: []
---

## In Ultimate's repository

- Run the tests your change reaches with `pnpm test:affected`, and the project's checks with `pnpm check`. Load tests run only in ultimate-eval.
- For UI work, show two things before you send it to review, because reviews kept finding them missing: each write records the right writer (the person, an agent or the app), and one rejected or failed write leaves the UI correct.

## Review size on this machine

Review costs add up here. Size it to the change:

- **Small changes** (no `server/`, `shared/` or `bin/` edits, nothing security-relevant, roughly under 150 changed lines): run one `reviewer-correctness` directly on the range, not the `reviewer` team lead. Re-review a fix only when the reviewer found a blocker in it.
- **Everything else** (`server/`, `shared/`, `bin/`, security, storage, large changes): use `reviewer`, which runs the full team.

When review findings keep coming from machinery the branch itself added, propose a smaller design to @ultimate before patching the next race: the two-mic dictation design, and streaming dictation, which moved to an overlay after four rounds, both shrank that way.
