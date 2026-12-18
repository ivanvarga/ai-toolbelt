# The screen and the card

`cards.mjs` draws all of this on every move, so the layout is always the same. Read this when the user asks what a part of the card means or why a file got its level.

## Screen (cmux present)

Three areas that never multiply:

- chat: the short card and the conversation
- the diff of the current file: one `cmux diff` pane, the previous one closed on every move
- the review page `<dir>/review.md`: one `cmux markdown` pane, rewritten on every move (file list with states, then the full card)

The flowchart opens at the start and on `flow`, replacing the one opened before. Everything opens in the workspace from `--workspace <ref>`, or this terminal's workspace. Without cmux the full card is printed in chat with the patch file path; nothing else changes.

## The card

```
WHERE WE ARE  <task> | <repo> on <branch> | Review: file <i> of <N> | <r> reviewed, <c> changed, <s> skipped
FILE <i> of <N>   <path>   <new | changed | deleted | renamed from X>   +<added> -<removed> lines
ATTENTION: <LOOK CLOSELY | NORMAL | SKIM>
What this file is for / What changed here
Why it is ranked <level> (found by script, not by AI): each rule with path:line
Possible bugs (only when there are any): CONFIRMED or SUSPECTED, NOT CHECKED: when <trigger>, <result>  file:line
Linter: whether it fixed this file, then each problem or suggestion left, with file:line
Functions touched: Function | State | What it does now | Database | Outside calls | Other effects | Used by
  (NEW / GONE marks; "none found" is a statement; documents list changed sections instead)
Not checked automatically: calls the script could not classify, with any AI reading
What to check (at most 3, each with a line) / In the flowchart / Tests / Words used here
Your notes and changes on this file
Type next, back, go <number or name>, list, important, or just talk about this file.
```

## Attention levels

The rules live in `signals.json` and are printed on the card.

- **LOOK CLOSELY**: database writes, structure or migration files, login or permission code, changed or removed entry points and shared functions, sends that cannot be undone, file deletes or overwrites, settings, environment names, dependencies, build or deploy files.
- **NORMAL**: database reads, outside reads, files imported by 5 or more files, more than 80 changed lines.
- **SKIM**: everything else.

A confirmed possible bug also makes a file LOOK CLOSELY and puts `[bug]` on its flowchart step; it is the only AI finding that changes a level. A suspected one changes nothing.

If the user disagrees with a level, the fix is a rule in `signals.json` or `.tb/review-signals.json`, not different words.
