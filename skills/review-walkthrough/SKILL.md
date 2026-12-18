---
name: tb:review-walkthrough
description: "Guided, file-by-file walkthrough of a code change for the user to understand it: explain this diff, walk me through the changes, review file by file with me, what did the AI (or another agent) change, take me through what you built before the PR or merge. Load it before running git diff yourself: its scripts find which changed functions write to the database, call outside services or touch login and settings, rank which files need a close look, skip tests, and draw a flowchart of the whole change; each file card also lists possible bugs with what triggers them; then the user asks questions per file and types next to move on. Also the orchestrator review step before the PR question. Not for a full code review, PR descriptions, change-map diagrams, catching up on a branch, or explaining one existing function."
---

# Review walkthrough

Walk the user through a change one file at a time, so they understand what it does before it ships. The user's rules:

- A flowchart of the whole change comes first, then one file at a time. Test files are skipped.
- Each file is its own small conversation. Only the word `next` (or the other move words in section 4) moves on. Questions, "ok" and "looks good" never move.
- Each file shows its functions and what they do to the database and to outside services.
- Plain words, and every reply starts with `TL;DR:`.

Scripts find the facts (which functions changed, which write to a database, call out, touch login or settings, delete code) and decide how much attention a file needs. The AI only explains those facts in plain words; it never ranks.

Scripts live in `${CLAUDE_SKILL_DIR}/scripts`, called `<scripts>` below. Give subagents the absolute path: they cannot resolve the variable. Run `cards.mjs` and `html.mjs` yourself, so navigation is the same every time; in REPORT.md name this in the Delegation line as `ran review scripts`.

No human reachable (headless): skip the walkthrough and write `review walkthrough skipped: no human` in REPORT.md.

## 0. Task file

`TASK.md` beside `DECISIONS.md` gives the task name for every card. Set its `Stage` to `4 review with you` now. Only `Stage`, `Done` and `Waiting on you` change later.

```
Task: <short name in plain words, 3 to 6 words>
Goal: <one sentence>
You asked: "<the user's words, one or two sentences>"
Where: <repo name> on <branch>
Stage: <1 planning | 2 building | 3 checking | 4 review with you | 5 pull request>
Done: <one line>
Waiting on you: <nothing | the exact decision>
```

Asked directly (no orchestrator run, e.g. "explain this diff"): write `TASK.md` in the handoff directory from the user's request and review the current checkout. Brief the helper with no base and no head unless the user named a range: `facts.mjs` then reviews the uncommitted work (staged, unstaged and new files that git does not ignore) when there is any, otherwise the branch against its base branch. Say which one it reviewed in the TL;DR.

## 1. Prepare

Make a handoff directory `<dir>`: the session scratchpad if there is one, otherwise `mktemp -d`. Never the repo.

Spawn ONE `tb:verifier-review` with gate `walkthrough`. Brief it with: the branch, worktree path, fetched base, plan or SPEC.md, the `TASK.md` path, `<dir>`, `<scripts>`, and `<scripts>/../references/prepare.md` as its instructions. It first lints and autofixes the changed files with `lint.mjs` (the project's own rules, else the standard ones), so the review shows fixed code, then writes `lint.json`, `facts.json`, `walkthrough.json`, `flow.json` and maybe `data.json` in `<dir>`.

Then run `node <scripts>/cards.mjs check --dir <dir>` yourself. If it fails, do not open the review: send the problems to a fresh walkthrough helper.

## 2. Plain words

`cards.mjs check` enforces plain words in the written cards (the list is in `references/prepare.md`). The same three rules hold for everything you say in chat:

1. Do not name things. No invented labels ("the coalescer", "phase B", "option 2"); say what the thing does.
2. Explain a term the first time, in the same sentence: "a migration (a one-time script that changes the database structure)".
3. Function and file names go in backticks and must be real.

## 3. Open

```bash
node <scripts>/cards.mjs open --dir <dir> --workspace <ref>
```

It creates `walkthrough-state.json`, opens the flowchart, the review page and the first file's diff, and prints the opening lines ("9 files. 3 need a close look: 2, 3, 7." and what the linter fixed and left) plus the short card; each card lists the linter problems left in its file. Reply with your TL;DR line, then the script output. When `data.json` exists, open it too:

```bash
node <scripts>/../../mermaid-render/scripts/html.mjs --title "Data" --out <dir>/data.html < <dir>/data.json
```

Every reply in the walkthrough starts `TL;DR: <Task> (<repo>, review with you): <punchline>`.

## 4. Moving (only these words move)

| User types | You run `node <scripts>/cards.mjs <command> --dir <dir>` with |
|---|---|
| `next` or `n` | `next`: marks this file reviewed, shows the next |
| `back` | `back` |
| `go 5` or `go cancel` | `go 5` / `go cancel`: jump by number or by part of the path; two matches are listed and you stay put |
| `important` | `important`: next LOOK CLOSELY file not reviewed yet |
| `skip` | `skip`: marks skipped, shows the next |
| `list` | `list`: all files with attention and state, stay put |
| `flow` | `flow`: reopens the flowchart, stay put |
| `where` | `where`: reprints the WHERE WE ARE line and this card |
| `done` or `stop` | section 7 |

Relay the script output as is, after your TL;DR line. Only `next` marks a file reviewed; a jump does not. Never move on your own: the user decides when a file is understood.

Only `cards.mjs` opens and closes the review panes. Never run `cmux diff`, `cmux markdown` or `cmux close-surface` yourself during the walkthrough: a pane the script did not open is never closed, so views pile up. If the output ends with `The change itself: <patch>` instead of the panes line, the diff did not open; run `where` to try again.

## 5. Talking about the current file

Anything else is about the file on screen: questions, "why", "show me the call", "ok", "looks good", objections, change requests. End every such reply with `Still on file <i> of <N> (<path>). Type next to move on.`

- **Question**: run `cards.mjs pack --dir <dir>`; it prints the path of a pack with the task, card, patch, last 5 questions and answers, and change requests. Spawn a fresh `tb:quick` with the pack path (`tb:researcher` when it needs digging across the repo, such as "who else calls this?"). Tell it: answer only about this file; if a caller or callee elsewhere matters, name its file and line and stop; quote at most 10 lines; plain words and the three rules above. Relay the answer, then save it with `cards.mjs ask --q "<question>" --a "<answer>" --dir <dir>`.
- **Something in another file**: answer briefly and say where: "That happens in file 5 (`src/api/orders.ts`). Type `go 5` to look at it."
- **Comment or "looks good"**: `cards.mjs note <text> --dir <dir>`.
- **"Show me the call"**: file and line, at most 10 quoted lines in chat. The diff pane stays on this file.
- **"Fix it"** about a possible bug on the card: a change request (section 6) naming that bug.

Use a fresh helper per question rather than one long-lived helper per file: it reads the current patch, and the state file keeps the conversation.

## 6. Change requests

1. `cards.mjs change <request> --dir <dir>` prints the id (`c1`) and marks the file `changing`.
2. A large request (it changes the design, not one function) is not built silently: say so and ask for one word, `build` or `note` (`note` keeps it as a comment for after the review).
3. Build it in the background: a fresh `tb:executor` on the same branch with the request, the pack and GOTCHAS.md, then `cards.mjs change-state c1 building --dir <dir>`. One builder at a time, because two on one branch collide; later requests wait in `queue`. The user keeps reviewing meanwhile.
4. When it finishes: `change-state c1 done` (or `failed "<reason>"`), re-run `lint.mjs` and `facts.mjs` as in `references/prepare.md`, then `cards.mjs refresh --dir <dir>`. It marks the requested file and every reviewed file whose patch changed as `changed-look-again`, and prints `rewriteWords`: have a fresh walkthrough helper rewrite only those entries, then `check` again.
5. The next script output starts with a notice ("Change c1 is done; files 3 and 5 changed since you looked, type `go 3`."). A failure is reported the same way and stays listed.
6. The slow full checks (review gates and the recorded run) run once, at `done`, if any change was made.

The screen layout, the card and the attention rules are in `references/card.md`; read it when the user asks what part of the card means or why a file got its level.

## 7. End

Run `cards.mjs summary --dir <dir>` and tell the user, TL;DR first: reviewed, skipped and changed counts, every change request and what happened to it, and whether the approved plan held. If any change was made, run the full checks once more before the PR question. Then run `cards.mjs close --dir <dir>` (closes the review page, the diff and the flowchart), set `TASK.md` `Stage` to `5 pull request`, and continue with the PR question.
