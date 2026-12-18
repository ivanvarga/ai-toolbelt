# Preparing the walkthrough

For the helper that gets the `walkthrough` gate. You write words only; the scripts find the facts and decide how much attention each file needs. Work in the handoff directory `<dir>` from the brief, never the repo. `<scripts>` is the absolute scripts path from the brief.

## Steps

1. Lint and autofix the changed files, so the review shows fixed code:

   ```bash
   node <scripts>/lint.mjs --repo <worktree> --base <base> --out <dir>/lint.json
   ```

   It uses the project's own linter and rules when the project has them, otherwise the standard rules (installed once outside any repo). It only touches the changed files, leaves test files to the project's own rules, and never blocks: a missing tool is one line in its output. The fixes stay uncommitted. Put its first line in your hand-back.

2. Find the facts:

   ```bash
   node <scripts>/facts.mjs --repo <worktree> --base <base> --out <dir>/facts.json
   ```

   Nobody edits `facts.json`. With `--base` and no `--head` it sees the changes between `<base>` and the worktree, uncommitted ones included, so the linter's fixes show. Add `--head <ref>` only to review a ref that is not checked out in the worktree (uncommitted work is then left out). When the brief gives no base, leave out `--base` in both commands: they review the uncommitted work if there is any (staged, unstaged and new files git does not ignore), otherwise the branch against its base branch. Re-run both the same way after a change request.

3. Write `<dir>/walkthrough.json` (shape below). The order of `files` is the story order: how the change reads top-down.
4. Write `<dir>/flow.json`: ONE `tb:mermaid-render` flowchart of the whole change. Never split it; group steps in subgraphs; show every branch. Each node lists what it stands for in `symbols`: `"<path>#<function id>"` or `"<path>"`. Then run:

   ```bash
   node <scripts>/facts.mjs --annotate-flow <dir>/flow.json --facts <dir>/facts.json --out <dir>/flow.annotated.json
   ```

   Fix `flow.json` until it exits 0. It fails when a function with a LOOK CLOSELY effect is not named by any step. The script adds the badges (`[DB write]`, `[calls out]`, `[sends]`, ...) and the thick borders; you decide the grouping and the wording only.
5. Write `<dir>/data.json` only when a data structure changed (a `tb:mermaid-render` class or ER model).
6. Run `node <scripts>/cards.mjs check --dir <dir>` and fix the words until it passes.

## walkthrough.json

```json
{
  "taskFile": "/abs/TASK.md",
  "tldr": "Plain words: what the whole change does.",
  "terms": { "refund": "giving the customer their money back" },
  "files": [
    {
      "path": "src/orders/cancel-order.ts",
      "purpose": "One sentence about the file as a whole, not about the change.",
      "changed": "One or two plain sentences.",
      "check": [{ "text": "If the refund fails, is the order left cancelled?", "line": 41 }],
      "nodes": ["cancel"],
      "functions": { "cancelOrder": { "does": "One plain sentence.", "aiEffects": [{ "column": "other", "text": "saves a history line" }] } },
      "calls": { "audit.record(...)": "It looks like it saves a line of history." },
      "bugs": [{ "trigger": "the refund call fails after the order is saved", "result": "the order shows cancelled but the customer never gets the money back", "at": "src/orders/cancel-order.ts:44", "label": "confirmed" }],
      "terms": {}
    }
  ]
}
```

- Every file in `facts.json` gets an entry, and every function in it gets `does`.
- At most 3 `check` items per file, each with a line number.
- `aiEffects` (columns `database`, `outside`, `other`) and `calls` explain only what the script could not find. The card marks them "AI reading, not checked".
- No attention, reason or ordering fields: the script owns those.

## Possible bugs

`bugs` lists real bugs only; leave it out when there are none, never fill it. A bug counts only when you can name the concrete input, state or sequence that reaches it (`trigger`), the wrong result for the user or the data (`result`), and where (`at`, `file:line`). Illustrative kinds: a wrong condition or off-by-one, an unhandled rejection or half-finished write, a race or double submit, a missing await, a stale cache, a caller broken by a changed signature, a permission check skipped on one path, data lost on delete or migration.

Never list: a guard for a case the types, callers or framework already rule out; style; "consider adding validation"; anything with no trigger that can actually happen.

Before writing one, search the callers and the types, try to prove it wrong, and reproduce it cheaply when you can (a small script in `<dir>`, never in the repo). `label` is `confirmed` (reproduced, or proven from the code) or `suspected, not checked`. A confirmed bug raises its file to LOOK CLOSELY and marks its flowchart step, so the file must be named by a step.

## What `cards.mjs check` rejects

- a word from `plain-words.json` (it prints the replacement)
- a backticked name that is not a changed function or file
- a CamelCase, snake_case or ALL-CAPS word outside backticks that is not in `terms`
- a file name outside backticks
- a sentence over 25 words
- a `purpose` of more than one sentence
- a `check` item without a line
- a bug without `trigger`, `result`, `at` as `file:line`, or `label`; a confirmed bug whose file no flowchart step names

## Skipped files

The script skips tests, lockfiles, generated and vendored files (`skip` in `signals.json`). Test files only show on the card as "test changed with it". A project can add its own patterns in `.tb/review-signals.json` (same shape as `signals.json`; lists are added, `kinds` merged).
