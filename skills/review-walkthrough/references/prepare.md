# Preparing the walkthrough

For the helper that gets the `walkthrough` gate. You write words only; the scripts find the facts and decide how much attention each file needs. Work in the handoff directory `<dir>` from the brief, never the repo. `<scripts>` is the absolute scripts path from the brief.

## Steps

1. Find the facts:

   ```bash
   node <scripts>/facts.mjs --repo <worktree> --base <base> --head <branch> --out <dir>/facts.json
   ```

   Nobody edits `facts.json`. With `--base` it sees committed changes between `<base>` and `<head>`. When the brief gives no base, leave out `--base` and `--head`: it reviews the uncommitted work if there is any (staged, unstaged and new files git does not ignore), otherwise the branch against its base branch. Re-run it the same way after a change request.

2. Write `<dir>/walkthrough.json` (shape below). The order of `files` is the story order: how the change reads top-down.
3. Write `<dir>/flow.json`: ONE `tb:mermaid-render` flowchart of the whole change. Never split it; group steps in subgraphs; show every branch. Each node lists what it stands for in `symbols`: `"<path>#<function id>"` or `"<path>"`. Then run:

   ```bash
   node <scripts>/facts.mjs --annotate-flow <dir>/flow.json --facts <dir>/facts.json --out <dir>/flow.annotated.json
   ```

   Fix `flow.json` until it exits 0. It fails when a function with a LOOK CLOSELY effect is not named by any step. The script adds the badges (`[DB write]`, `[calls out]`, `[sends]`, ...) and the thick borders; you decide the grouping and the wording only.
4. Write `<dir>/data.json` only when a data structure changed (a `tb:mermaid-render` class or ER model).
5. Run `node <scripts>/cards.mjs check --dir <dir>` and fix the words until it passes.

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
      "terms": {}
    }
  ]
}
```

- Every file in `facts.json` gets an entry, and every function in it gets `does`.
- At most 3 `check` items per file, each with a line number.
- `aiEffects` (columns `database`, `outside`, `other`) and `calls` explain only what the script could not find. The card marks them "AI reading, not checked".
- No attention, reason or ordering fields: the script owns those.

## What `cards.mjs check` rejects

- a word from `plain-words.json` (it prints the replacement)
- a backticked name that is not a changed function or file
- a CamelCase, snake_case or ALL-CAPS word outside backticks that is not in `terms`
- a file name outside backticks
- a sentence over 25 words
- a `purpose` of more than one sentence
- a `check` item without a line

## Skipped files

The script skips tests, lockfiles, generated and vendored files (`skip` in `signals.json`). Test files only show on the card as "test changed with it". A project can add its own patterns in `.tb/review-signals.json` (same shape as `signals.json`; lists are added, `kinds` merged).
