#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { currentWorkspaceRef } from "../../mermaid-render/scripts/html.mjs";
import { loadSignals } from "./facts.mjs";

const HTML_SCRIPT = fileURLToPath(new URL("../../mermaid-render/scripts/html.mjs", import.meta.url));
const PLAIN_WORDS = JSON.parse(readFileSync(new URL("./plain-words.json", import.meta.url), "utf8"));
const LEVEL_WORDS = { "look-closely": "LOOK CLOSELY", normal: "NORMAL", skim: "SKIM" };
const STATUS_WORDS = { added: "new", modified: "changed", deleted: "deleted" };
const BUG_LABELS = ["confirmed", "suspected, not checked"];
const COMMAND_LINE = "Type next, back, go <number or name>, list, important, or just talk about this file.";
const USAGE = "usage: cards.mjs <check|open|go <n|name>|next|back|skip|important|list|where|flow|pack [n]|note <text>|ask --q <q> --a <a>|change <text>|change-state <id> <state> [note]|refresh|summary|close> --dir <dir>";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function factsFor(ctx, path) {
  return ctx.facts.files.find((file) => file.path === path);
}

function wordsFor(ctx, path) {
  return ctx.words.files.find((file) => file.path === path) ?? {};
}

function hasConfirmedBug(words) {
  return (words.bugs ?? []).some((bug) => bug.label === "confirmed");
}

function attentionOf(ctx, path) {
  if (hasConfirmedBug(wordsFor(ctx, path))) return "look-closely";
  return factsFor(ctx, path).attention;
}

function cell(text) {
  return String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function whereLine(ctx) {
  const files = ctx.state.files;
  const count = (status) => files.filter((file) => file.status === status).length;
  const changed = files.filter((file) => file.changes.length).length;
  const taskFile = ctx.state.taskFile;
  const taskText = taskFile && existsSync(taskFile) ? readFileSync(taskFile, "utf8") : "";
  const task = taskText.match(/^Task:\s*(.+)$/m)?.[1].trim() ?? "task not named";
  return `WHERE WE ARE  ${task} | ${basename(ctx.facts.repo)} on ${ctx.facts.branch} | Review: file ${ctx.state.current + 1} of ${files.length} | ${count("reviewed")} reviewed, ${changed} changed, ${count("skipped")} skipped`;
}

function fileLine(ctx, index) {
  const facts = factsFor(ctx, ctx.state.files[index].path);
  const status = facts.status === "renamed" ? `renamed from ${facts.oldPath}` : STATUS_WORDS[facts.status];
  return `FILE ${index + 1} of ${ctx.state.files.length}   \`${facts.path}\`   ${status}   +${facts.added} -${facts.removed} lines`;
}

function reasonLines(facts, words) {
  const lines = facts.reasons.map((reason) => {
    const where = reason.side === "old" ? `was ${facts.oldPath ?? facts.path}:${reason.line}` : `${facts.path}:${reason.line}`;
    return `- ${reason.text}   \`${where}\``;
  });
  if (!lines.length) lines.push(`No database, outside call, login or config found. ${facts.added + facts.removed} lines changed.`);
  if (hasConfirmedBug(words)) lines.push("- a possible bug below is confirmed (found by AI, checked against the code)");
  return lines;
}

function bugLines(words) {
  return (words.bugs ?? []).map((bug) => `- ${bug.label.toUpperCase()}: when ${bug.trigger}, ${bug.result}   \`${bug.at}\``);
}

function lintLines(ctx, path) {
  if (!ctx.lint) return [];
  const fixed = ctx.lint.fixedFiles.includes(path) ? ["- the linter fixed this file before the review; the diff shows the fixed code"] : [];
  const left = ctx.lint.problems.filter((problem) => problem.path === path).map((problem) => `- ${problem.severity === "error" ? "problem" : "suggestion"}: ${problem.message} (${problem.rule})   \`${path}:${problem.line}\``);
  return [...fixed, ...left];
}

function effectCell(fn, aiEffects, column, kinds) {
  const found = fn.effects.filter((effect) => kinds[effect.kind].column === column).map((effect) => {
    let text = `${kinds[effect.kind].short}: ${effect.target}`;
    if (effect.kind === "db-read") text = `reads ${effect.target}`;
    if (effect.kind === "db-write") text = `writes ${effect.target}: ${effect.fields ? effect.fields.join(", ") : "fields not readable automatically"}`;
    if (column === "outside") text = `${effect.method ?? ""} ${effect.target}${effect.fields ? `, sends: ${effect.fields.join(", ")}` : ""}`.trim();
    if (effect.delta === "new") return `NEW: ${text}`;
    if (effect.delta === "gone") return `GONE: ${text} (was line ${effect.line})`;
    return text;
  });
  const guessed = aiEffects.filter((effect) => effect.column === column).map((effect) => `${effect.text} (AI reading, not checked)`);
  const all = [...found, ...guessed];
  return all.length ? all.join("; ") : "none found";
}

export function render(ctx, index, kinds) {
  const entry = ctx.state.files[index];
  const facts = factsFor(ctx, entry.path);
  const words = wordsFor(ctx, entry.path);
  const level = LEVEL_WORDS[attentionOf(ctx, entry.path)];
  const bugs = bugLines(words);
  const lint = lintLines(ctx, entry.path);

  const functionLines = [];
  if (facts.language === "document") {
    functionLines.push("**What changed in this file**", "", ...facts.sections.slice(0, 15).map((section) => `- ${section}`));
    if (facts.sections.length > 15) functionLines.push(`- and ${facts.sections.length - 15} more`);
  } else {
    functionLines.push("**Functions touched**", "", "| Function | State | What it does now | Database | Outside calls | Other effects | Used by |", "|---|---|---|---|---|---|---|");
    for (const fn of facts.functions) {
      const fnWords = words.functions?.[fn.id] ?? {};
      const aiEffects = fnWords.aiEffects ?? [];
      let usedBy = fn.usedBy?.count === 1 ? "1 file" : `${fn.usedBy?.count ?? 0} files`;
      if (fn.usedBy?.local) usedBy = "this file only";
      const row = [`\`${fn.id}\` line ${fn.line}`, fn.state, fnWords.does ?? "(no words written yet)", effectCell(fn, aiEffects, "database", kinds), effectCell(fn, aiEffects, "outside", kinds), effectCell(fn, aiEffects, "other", kinds), usedBy];
      functionLines.push(`| ${row.map(cell).join(" | ")} |`);
    }
    const removed = facts.functions.filter((fn) => fn.state === "removed").length;
    functionLines.push("");
    if (facts.functionsTotal !== null) functionLines.push(`${facts.functions.length - removed} of ${facts.functionsTotal} functions in this file changed, ${removed} removed.`);
    if (facts.rangeSource === "approximate" && facts.language === "parsed") functionLines.push("Function list is approximate: the project's typescript package could not be loaded.");
    if (facts.language === "approximate") functionLines.push("Function list is approximate for this language.");
  }

  const calls = facts.functions.flatMap((fn) => fn.unclassified);
  const callsTotal = facts.functions.reduce((sum, fn) => sum + fn.callsTotal, 0);
  const uncheckedLines = calls.flatMap((call) => {
    const line = `- \`${call.call}\`   \`${facts.path}:${call.line}\``;
    const reading = words.calls?.[call.call];
    return reading ? [line, `  AI reading, not checked: ${reading}`] : [line];
  });
  if (!calls.length) uncheckedLines.push(`Nothing: all ${callsTotal} calls in the touched functions were classified.`);

  const steps = (words.nodes ?? []).map((id) => (ctx.flow?.nodes ?? []).find((node) => node.id === id)).filter(Boolean);
  const stepText = steps.map((node) => `"${[node.label, ...(node.badges ?? [])].join(" ")}"`).join(", ") || "none";
  const checks = (words.check ?? []).map((check, i) => `${i + 1}. ${check.text}   line ${check.line}`);

  const body = [
    whereLine(ctx), "",
    fileLine(ctx, index), "",
    `ATTENTION: ${level}`, "",
    "**What this file is for**", "", words.purpose ?? "(no words written yet)", "",
    "**What changed here**", "", words.changed ?? "(no words written yet)", "",
    `**Why it is ranked ${level}**   (found by script, not by AI)`, "", ...reasonLines(facts, words), "",
    ...(bugs.length ? ["**Possible bugs**", "", ...bugs, ""] : []),
    ...(ctx.lint ? ["**Linter**", "", ...(lint.length ? lint : ["Nothing left to fix in this file."]), ""] : []),
    ...functionLines, "",
    "**Not checked automatically**", "", ...uncheckedLines, "",
    "**What to check**", "", ...(checks.length ? checks : ["none"]), "",
    "**In the flowchart**", "", `Steps: ${stepText}`, "",
    "**Tests**", "", facts.testChanged ? `Test file changed with it: \`${facts.testChanged}\`` : "No test file changed for this file.", "",
  ].join("\n");

  const terms = Object.entries({ ...(ctx.words.terms ?? {}), ...(words.terms ?? {}) }).filter(([term]) => body.toLowerCase().includes(term.toLowerCase()));
  const notes = [
    ...entry.comments.map((comment) => `- note: ${comment}`),
    ...entry.thread.slice(-3).map((turn) => `- you asked: ${turn.q}`),
    ...entry.changes.map((change) => `- change ${change.id} (${change.state}): ${change.request}${change.note ? `, ${change.note}` : ""}`),
  ];
  return [
    body,
    "**Words used here**", "", ...(terms.length ? terms.map(([term, meaning]) => `- ${term}: ${meaning}`) : ["none"]), "",
    "**Your notes and changes on this file**", "", ...(notes.length ? notes : ["(none yet)"]), "",
    COMMAND_LINE,
  ].join("\n");
}

function patchFile(ctx, index) {
  const facts = factsFor(ctx, ctx.state.files[index].path);
  const paths = facts.oldPath ? [facts.oldPath, facts.path] : [facts.path];
  const patch = execFileSync("git", ["-C", ctx.facts.repo, "diff", "-M", `${ctx.facts.base}...${ctx.facts.head}`, "--", ...paths], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  mkdirSync(join(ctx.dir, "patches"), { recursive: true });
  const file = join(ctx.dir, "patches", `${index + 1}.diff`);
  writeFileSync(file, patch);
  return file;
}

function cmux(args, attempts = 1) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = spawnSync("cmux", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    if (result.status === 0) return result.stdout.trim();
    if (attempt < attempts) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  return "";
}

function workspace(ctx) {
  if (process.env.TB_REVIEW_NO_PANES === "1" || !process.env.CMUX_WORKSPACE_ID) return "";
  ctx.state.workspace ||= arg("--workspace") ?? currentWorkspaceRef();
  return ctx.state.workspace;
}

function surfaceOf(output) {
  return output.match(/surface=(\S+)/)?.[1] ?? null;
}

function closeSurface(ws, surface) {
  cmux(["close-surface", "--surface", surface, "--workspace", ws], 3);
}

function takeNotice(ctx) {
  const notice = ctx.state.notice;
  ctx.state.notice = "";
  return notice ? `${notice}\n\n` : "";
}

function show(ctx, index, kinds) {
  ctx.state.current = index;
  const rows = ctx.state.files.map((entry, i) => {
    const marker = i === ctx.state.current ? "**>**" : "";
    return `| ${marker} | ${i + 1} | ${LEVEL_WORDS[attentionOf(ctx, entry.path)]} | ${entry.status} | \`${cell(entry.path)}\` |`;
  });
  const page = join(ctx.dir, "review.md");
  writeFileSync(page, [`# ${whereLine(ctx)}`, "", "|  | # | Attention | State | File |", "|---|---|---|---|---|", ...rows, "", "---", "", render(ctx, index, kinds), ""].join("\n"));
  const patch = patchFile(ctx, index);

  const ws = workspace(ctx);
  if (ws) {
    const previous = ctx.state.panes.diff;
    ctx.state.panes.diff = surfaceOf(cmux(["diff", patch, "--title", ctx.state.files[index].path, "--workspace", ws, "--focus", "false"], 5));
    if (previous) closeSurface(ws, previous);
    if (!ctx.state.panes.review && ctx.state.panes.diff) {
      ctx.state.panes.review = surfaceOf(cmux(["markdown", "open", page, "--workspace", ws, "--surface", ctx.state.panes.diff, "--direction", "down", "--focus", "false"], 3));
    }
  }
  if (!ws || !ctx.state.panes.review || !ctx.state.panes.diff) return `${takeNotice(ctx)}${render(ctx, index, kinds)}\n\nThe change itself: ${patch}`;

  const facts = factsFor(ctx, ctx.state.files[index].path);
  const words = wordsFor(ctx, facts.path);
  const short = [whereLine(ctx), "", fileLine(ctx, index), "", `ATTENTION: ${LEVEL_WORDS[attentionOf(ctx, facts.path)]}`, ...reasonLines(facts, words), ...bugLines(words), ...lintLines(ctx, facts.path), "", words.purpose ?? "", "", words.changed ?? "", "", COMMAND_LINE];
  return `${takeNotice(ctx)}${short.join("\n")}\n\nThe full card and the diff are in the panes on the right.`;
}

function markCurrent(ctx, status) {
  const entry = ctx.state.files[ctx.state.current];
  if (entry.status === "changing") return;
  entry.status = status;
  if (status === "reviewed") entry.reviewedPatchHash = factsFor(ctx, entry.path).patchHash;
}

function stay(ctx, message) {
  return `${takeNotice(ctx)}${message}\nStill on file ${ctx.state.current + 1} of ${ctx.state.files.length} (${ctx.state.files[ctx.state.current].path}). Type next to move on.`;
}

function moveForward(ctx, kinds) {
  if (ctx.state.current + 1 >= ctx.state.files.length) return stay(ctx, "That was the last file. Type done for the summary, or go <number> to look again.");
  return show(ctx, ctx.state.current + 1, kinds);
}

function openFlow(ctx) {
  if (!ctx.flowFile) return "No flowchart was prepared for this review.";
  const out = join(ctx.dir, "flow.html");
  const ws = workspace(ctx);
  if (ws && ctx.state.panes.flow) closeSurface(ws, ctx.state.panes.flow);
  const bugPaths = ctx.words.files.filter(hasConfirmedBug).map((file) => file.path);
  for (const node of ctx.flow.nodes ?? []) {
    if (!(node.symbols ?? []).some((ref) => bugPaths.includes(ref.split("#")[0]))) continue;
    node.badges = [...(node.badges ?? []), "[bug]"];
    node.emphasis = "strong";
  }
  const result = spawnSync(process.execPath, [HTML_SCRIPT, "--title", "Change flow", "--out", out], { input: JSON.stringify(ctx.flow), encoding: "utf8" });
  ctx.state.panes.flow = surfaceOf(result.stderr) ?? ctx.state.panes.flow;
  return `Flowchart opened (${out}).`;
}

function wordCount(text) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function sentences(text) {
  return text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
}

export function checkWords(facts, walkthrough, flow) {
  const problems = [];
  const terms = new Set(Object.keys(walkthrough.terms ?? {}).map((term) => term.toLowerCase()));
  const known = new Set();
  const basenames = new Set();
  for (const file of facts.files) {
    known.add(file.path);
    basenames.add(basename(file.path));
    known.add(basename(file.path));
    for (const fn of file.functions) {
      known.add(fn.id);
      known.add(fn.id.split(".").pop());
      fn.effects.forEach((effect) => known.add(effect.target));
      fn.unclassified.forEach((call) => {
        known.add(call.call);
        known.add(call.call.replace(/\(\.\.\.\)$/, ""));
      });
    }
  }

  const checkText = (where, text, fileTerms) => {
    if (!text) return;
    const allTerms = new Set([...terms, ...Object.keys(fileTerms ?? {}).map((term) => term.toLowerCase())]);
    for (const [word, replacement] of Object.entries(PLAIN_WORDS.banned)) {
      if (new RegExp(`(^|[^\\w-])${word.replace(/-/g, "\\-")}s?(?![\\w-])`, "i").test(text)) problems.push(`${where}: uses "${word}", say "${replacement}"`);
    }
    for (const [, name] of text.matchAll(/`([^`]+)`/g)) {
      const bare = name.replace(/\(\)$/, "");
      if (!known.has(bare) && !allTerms.has(bare.toLowerCase())) problems.push(`${where}: \`${name}\` is not a changed function or file`);
    }
    const plain = text.replace(/`[^`]+`/g, " ");
    const tokens = [
      ...plain.matchAll(/\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*\b/g),
      ...plain.matchAll(/\b[A-Za-z0-9]+_[A-Za-z0-9_]+\b/g),
      ...plain.matchAll(/\b[A-Z][A-Z0-9]+\b/g),
    ].map((match) => match[0]);
    for (const token of new Set(tokens)) {
      if (PLAIN_WORDS.allowed.includes(token) || allTerms.has(token.toLowerCase())) continue;
      problems.push(`${where}: "${token}" is a code word; put it in backticks or explain it in terms`);
    }
    for (const name of basenames) if (plain.includes(name)) problems.push(`${where}: file name "${name}" must be in backticks`);
    for (const sentence of sentences(plain)) {
      if (wordCount(sentence) > PLAIN_WORDS.maxSentenceWords) problems.push(`${where}: sentence longer than ${PLAIN_WORDS.maxSentenceWords} words: "${sentence.slice(0, 60)}..."`);
    }
  };

  checkText("tldr", walkthrough.tldr);
  for (const [term, meaning] of Object.entries(walkthrough.terms ?? {})) {
    if (wordCount(meaning) > PLAIN_WORDS.maxTermWords) problems.push(`terms.${term}: meaning longer than ${PLAIN_WORDS.maxTermWords} words`);
  }
  const wordPaths = walkthrough.files.map((file) => file.path);
  for (const file of facts.files) if (!wordPaths.includes(file.path)) problems.push(`${file.path}: no words written for this file`);
  const nodeIds = new Set((flow?.nodes ?? []).map((node) => node.id));
  for (const file of walkthrough.files) {
    const fileFacts = facts.files.find((f) => f.path === file.path);
    if (!fileFacts) {
      problems.push(`${file.path}: not a changed file`);
      continue;
    }
    if (wordPaths.indexOf(file.path) !== wordPaths.lastIndexOf(file.path)) problems.push(`${file.path}: listed twice`);
    const at = (field) => `${file.path} ${field}`;
    checkText(at("purpose"), file.purpose, file.terms);
    checkText(at("changed"), file.changed, file.terms);
    if (!file.purpose) problems.push(`${at("purpose")}: missing`);
    if (!file.changed) problems.push(`${at("changed")}: missing`);
    if (file.purpose && sentences(file.purpose).length > 1) problems.push(`${at("purpose")}: must be one sentence`);
    if ((file.check ?? []).length > PLAIN_WORDS.maxChecks) problems.push(`${at("check")}: at most ${PLAIN_WORDS.maxChecks} items`);
    (file.check ?? []).forEach((check, i) => {
      checkText(at(`check[${i}]`), check.text, file.terms);
      if (!Number.isInteger(check.line)) problems.push(`${at(`check[${i}]`)}: needs a line number`);
    });
    for (const [term, meaning] of Object.entries(file.terms ?? {})) {
      if (wordCount(meaning) > PLAIN_WORDS.maxTermWords) problems.push(`${at(`terms.${term}`)}: meaning longer than ${PLAIN_WORDS.maxTermWords} words`);
    }
    for (const id of file.nodes ?? []) if (flow && !nodeIds.has(id)) problems.push(`${at("nodes")}: "${id}" is not a step in the flowchart`);
    for (const fn of fileFacts.functions) if (!file.functions?.[fn.id]?.does) problems.push(`${at(`functions.${fn.id}`)}: "does" missing`);
    for (const [id, fnWords] of Object.entries(file.functions ?? {})) {
      if (!fileFacts.functions.some((fn) => fn.id === id)) problems.push(`${at(`functions.${id}`)}: not a changed function in this file`);
      checkText(at(`functions.${id}.does`), fnWords.does, file.terms);
      (fnWords.aiEffects ?? []).forEach((effect, i) => checkText(at(`functions.${id}.aiEffects[${i}]`), effect.text, file.terms));
    }
    for (const [call, reading] of Object.entries(file.calls ?? {})) checkText(at(`calls.${call}`), reading, file.terms);
    (file.bugs ?? []).forEach((bug, i) => {
      const where = at(`bugs[${i}]`);
      if (!bug.trigger) problems.push(`${where}: needs "trigger", the input, state or steps that reach it`);
      if (!bug.result) problems.push(`${where}: needs "result", the wrong result for the user or the data`);
      if (!/^[^\s:]+:\d+$/.test(bug.at ?? "")) problems.push(`${where}: needs "at" as file:line`);
      if (!BUG_LABELS.includes(bug.label)) problems.push(`${where}: "label" must be ${BUG_LABELS.map((label) => `"${label}"`).join(" or ")}`);
      checkText(`${where}.trigger`, bug.trigger, file.terms);
      checkText(`${where}.result`, bug.result, file.terms);
    });
    const onFlow = (flow?.nodes ?? []).some((node) => (node.symbols ?? []).some((ref) => ref.split("#")[0] === file.path));
    if (flow && hasConfirmedBug(file) && !onFlow) problems.push(`${at("bugs")}: a confirmed bug, but no step in the flowchart names this file`);
  }
  return problems;
}

function run(command, ctx, kinds) {
  const rest = process.argv.slice(3).filter((value, i, all) => !value.startsWith("--") && !all[i - 1]?.startsWith("--"));
  const entry = ctx.state.files[ctx.state.current];
  const count = (status) => ctx.state.files.filter((file) => file.status === status).length;

  if (command === "open") {
    const look = ctx.state.files.map((file, i) => ({ file, i })).filter(({ file }) => attentionOf(ctx, file.path) === "look-closely").map(({ i }) => i + 1);
    const opening = [
      `${ctx.state.files.length} files. ${look.length} need a close look${look.length ? `: ${look.join(", ")}` : ""}.`,
      ...(ctx.lint ? [ctx.lint.line, ...ctx.lint.notes] : []),
      `Test files changed too: ${ctx.facts.skipped.tests.length}. They are not shown; each card says when its test changed.`,
      openFlow(ctx),
      "",
    ];
    return opening.join("\n") + show(ctx, ctx.state.current, kinds);
  }
  if (command === "go" || command === "show") {
    const target = rest.join(" ");
    if (/^\d+$/.test(target)) {
      const index = Number(target) - 1;
      if (index < 0 || index >= ctx.state.files.length) return stay(ctx, `There is no file ${target}; there are ${ctx.state.files.length}.`);
      return show(ctx, index, kinds);
    }
    const matches = ctx.state.files.map((file, i) => ({ file, i })).filter(({ file }) => file.path.toLowerCase().includes(target.toLowerCase()));
    if (matches.length === 1) return show(ctx, matches[0].i, kinds);
    if (!matches.length) return stay(ctx, `No file path contains "${target}".`);
    return stay(ctx, [`${matches.length} files match "${target}"; type go <number>:`, ...matches.map(({ file, i }) => `  ${i + 1}. ${file.path}`)].join("\n"));
  }
  if (command === "next" || command === "n") {
    markCurrent(ctx, "reviewed");
    return moveForward(ctx, kinds);
  }
  if (command === "skip") {
    markCurrent(ctx, "skipped");
    return moveForward(ctx, kinds);
  }
  if (command === "back") return show(ctx, Math.max(0, ctx.state.current - 1), kinds);
  if (command === "important") {
    const total = ctx.state.files.length;
    for (let step = 1; step <= total; step++) {
      const index = (ctx.state.current + step) % total;
      const file = ctx.state.files[index];
      const open = !["reviewed", "skipped"].includes(file.status);
      if (open && attentionOf(ctx, file.path) === "look-closely") return show(ctx, index, kinds);
    }
    return stay(ctx, "No file left that needs a close look.");
  }
  if (command === "list") {
    const lines = ctx.state.files.map((file, i) => {
      const marker = i === ctx.state.current ? ">" : " ";
      return `${marker} ${i + 1}. ${LEVEL_WORDS[attentionOf(ctx, file.path)].padEnd(12)} ${file.status.padEnd(18)} ${file.path}`;
    });
    return stay(ctx, lines.join("\n"));
  }
  if (command === "where") return show(ctx, ctx.state.current, kinds);
  if (command === "flow") return stay(ctx, openFlow(ctx));
  if (command === "pack") {
    const index = rest[0] ? Number(rest[0]) - 1 : ctx.state.current;
    const packed = ctx.state.files[index];
    const taskText = ctx.state.taskFile && existsSync(ctx.state.taskFile) ? readFileSync(ctx.state.taskFile, "utf8") : "(no TASK.md)";
    const thread = packed.thread.slice(-5).flatMap((turn) => [`Q: ${turn.q}`, `A: ${turn.a}`]);
    const changes = packed.changes.map((change) => `- ${change.id} (${change.state}): ${change.request}${change.note ? `, ${change.note}` : ""}`);
    const text = [
      "# Task", taskText.trim(), "",
      "# Card", render(ctx, index, kinds), "",
      "# The change in this file", `Patch file: ${patchFile(ctx, index)}`, `Command: git -C "${ctx.facts.repo}" diff ${ctx.facts.base}...${ctx.facts.head} -- "${packed.path}"`, "",
      "# Conversation so far on this file", ...(thread.length ? thread : ["(none)"]), "",
      "# Change requests on this file", ...(changes.length ? changes : ["(none)"]), "",
    ].join("\n");
    const file = join(ctx.dir, `pack-${index + 1}.md`);
    writeFileSync(file, text);
    return file;
  }
  if (command === "note") {
    entry.comments.push(rest.join(" "));
    return stay(ctx, "Noted on this file.");
  }
  if (command === "ask") {
    entry.thread.push({ q: arg("--q"), a: arg("--a"), at: new Date().toISOString() });
    return "Saved.";
  }
  if (command === "change") {
    const id = `c${ctx.state.nextChange++}`;
    entry.changes.push({ id, request: rest.join(" "), state: "queued", note: "", statusBefore: entry.status });
    entry.status = "changing";
    ctx.state.queue.push(id);
    return id;
  }
  if (command === "change-state") {
    const [id, state, ...note] = rest;
    const owner = ctx.state.files.find((file) => file.changes.some((change) => change.id === id));
    const change = owner.changes.find((c) => c.id === id);
    change.state = state;
    if (note.length) change.note = note.join(" ");
    if (["done", "failed"].includes(state)) ctx.state.queue = ctx.state.queue.filter((queued) => queued !== id);
    if (state === "failed") {
      owner.status = change.statusBefore;
      ctx.state.notice = `Change ${id} failed${change.note ? `: ${change.note}` : ""}. It stays in the list on file ${ctx.state.files.indexOf(owner) + 1}.`;
    }
    return `Change ${id} is now ${state}.`;
  }
  if (command === "refresh") {
    for (const facts of ctx.facts.files) {
      if (ctx.state.files.some((file) => file.path === facts.path)) continue;
      ctx.state.files.push({ path: facts.path, status: "pending", patchHash: null, reviewedPatchHash: null, comments: [], thread: [], changes: [] });
    }
    const gone = ctx.state.files.filter((file) => !factsFor(ctx, file.path)).map((file) => file.path);
    ctx.state.files = ctx.state.files.filter((file) => factsFor(ctx, file.path));
    ctx.state.current = Math.min(ctx.state.current, ctx.state.files.length - 1);
    const lookAgain = [];
    const rewriteWords = [];
    ctx.state.files.forEach((file, i) => {
      const hash = factsFor(ctx, file.path).patchHash;
      if (file.patchHash !== hash) rewriteWords.push(file.path);
      const doneChange = file.changes.some((change) => change.state === "done" && !change.announced);
      if (doneChange || (file.status === "reviewed" && file.reviewedPatchHash !== hash)) {
        file.status = "changed-look-again";
        lookAgain.push(i + 1);
      }
      file.patchHash = hash;
    });
    const announced = ctx.state.files.flatMap((file) => file.changes).filter((change) => change.state === "done" && !change.announced);
    announced.forEach((change) => (change.announced = true));
    const parts = [];
    if (announced.length) parts.push(`Change ${announced.map((change) => change.id).join(", ")} is done`);
    if (lookAgain.length === 1) parts.push(`file ${lookAgain[0]} changed since you looked, type \`go ${lookAgain[0]}\``);
    if (lookAgain.length > 1) parts.push(`files ${lookAgain.slice(0, -1).join(", ")} and ${lookAgain[lookAgain.length - 1]} changed since you looked, type \`go ${lookAgain[0]}\``);
    if (gone.length) parts.push(`no longer part of the change: ${gone.join(", ")}`);
    if (parts.length) ctx.state.notice = `${parts.join("; ")}.`;
    return JSON.stringify({ lookAgain, rewriteWords, gone, notice: ctx.state.notice }, null, 2);
  }
  if (command === "summary") {
    const changes = ctx.state.files.flatMap((file) => file.changes.map((change) => `- ${change.id} on ${file.path}: ${change.request} -> ${change.state}${change.note ? ` (${change.note})` : ""}`));
    return [
      `${ctx.state.files.length} files: ${count("reviewed")} reviewed, ${count("skipped")} skipped, ${count("changed-look-again") + count("changing")} changed and not looked at again, ${count("pending")} not looked at.`,
      `Change requests: ${changes.length}`,
      ...changes,
      changes.length ? "A change was made during the review, so the full checks must run once more." : "No change was made during the review.",
    ].join("\n");
  }
  if (command === "close") {
    const ws = workspace(ctx);
    for (const surface of Object.values(ctx.state.panes)) if (ws && surface) closeSurface(ws, surface);
    ctx.state.panes = {};
    return "Closed the review panes.";
  }
  return USAGE;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  const dir = resolve(arg("--dir") ?? ".");
  const flowFile = [join(dir, "flow.annotated.json"), join(dir, "flow.json")].find(existsSync);
  const facts = readJson(join(dir, "facts.json"));
  const words = readJson(join(dir, "walkthrough.json"));
  const flow = flowFile ? readJson(flowFile) : null;
  const lintFile = join(dir, "lint.json");
  const lint = existsSync(lintFile) ? readJson(lintFile) : null;

  if (command === "check") {
    const problems = checkWords(facts, words, flow);
    if (problems.length) {
      process.stdout.write(problems.join("\n") + "\n");
      process.exit(1);
    }
    process.stdout.write("plain-words check passed\n");
  } else {
    const stateFile = join(dir, "walkthrough-state.json");
    const hashes = new Map(facts.files.map((file) => [file.path, file.patchHash]));
    const state = existsSync(stateFile) ? readJson(stateFile) : {
      current: 0,
      taskFile: words.taskFile ?? null,
      files: words.files.map((file) => ({ path: file.path, status: "pending", patchHash: hashes.get(file.path), reviewedPatchHash: null, comments: [], thread: [], changes: [] })),
      queue: [],
      nextChange: 1,
      panes: {},
      notice: "",
    };
    const ctx = { dir, facts, words, flow, flowFile, lint, state };
    const output = run(command, ctx, loadSignals(facts.repo).kinds);
    writeFileSync(stateFile, JSON.stringify(ctx.state, null, 2) + "\n");
    process.stdout.write(output + "\n");
  }
}
