#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SIGNALS_FILE = new URL("./signals.json", import.meta.url);
const BASE_SCRIPT = new URL("../../../scripts/git-base-branch.sh", import.meta.url);
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE", "MUTATION"];
const WRITE_COMMANDS = ["Put", "Delete", "Update", "Create", "Send", "Publish", "Invoke", "Start", "Copy", "Write", "BatchWrite", "Remove"];
const OUTSIDE = "(outside functions)";
const KEYED_FILES = [".json", ".yml", ".yaml", ".toml", ".env", ".ini", ".properties"];

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function git(repo, args, env = process.env) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
}

function grepFiles(repo, head, args) {
  try {
    return git(repo, ["grep", "-l", ...args, head, "--"]).split("\n").filter(Boolean).map((line) => line.slice(head.length + 1));
  } catch {
    return [];
  }
}

export function loadSignals(repo) {
  const signals = JSON.parse(readFileSync(SIGNALS_FILE, "utf8"));
  const projectFile = join(repo, ".tb", "review-signals.json");
  if (!existsSync(projectFile)) return signals;
  const extra = JSON.parse(readFileSync(projectFile, "utf8"));
  signals.effects.push(...(extra.effects ?? []));
  signals.paths.push(...(extra.paths ?? []));
  signals.ignoreCalls.push(...(extra.ignoreCalls ?? []));
  signals.skip.tests.push(...(extra.skip?.tests ?? []));
  signals.skip.other.push(...(extra.skip?.other ?? []));
  Object.assign(signals.kinds, extra.kinds ?? {});
  return signals;
}

export function parsePatch(patch) {
  const hunks = [];
  let hunk = null;
  for (const text of patch.split("\n")) {
    const header = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/);
    if (header) {
      hunk = { start: Number(header[2]), oldLine: Number(header[1]), newLine: Number(header[2]), context: header[3], added: [], removed: [] };
      hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (text.startsWith("+")) hunk.added.push({ line: hunk.newLine++, text: text.slice(1) });
    if (text.startsWith("-")) hunk.removed.push({ line: hunk.oldLine++, text: text.slice(1) });
  }
  return hunks;
}

const DECLARATIONS = [
  /^(?<indent>\s*)(?<exported>export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(?<name>[A-Za-z_$][\w$]*)\s*\((?<params>[^)]*)/,
  /^(?<indent>\s*)(?<exported>export\s+)?(?:const|let|var)\s+(?<name>[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?\((?<params>[^)]*)\)[^=]*=>/,
  /^(?<indent>\s*)(?<exported>export\s+)?(?:const|let|var)\s+(?<name>[A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?<params>[A-Za-z_$][\w$]*)\s*=>/,
  /^(?<indent>\s*)(?<exported>export\s+)?(?:const|let|var)\s+(?<name>[A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b[^(]*\((?<params>[^)]*)/,
  /^(?<indent>\s+)(?:(?:public|private|protected|static|async|get|set|override)\s+)*(?<name>[A-Za-z_$][\w$]*)\s*\((?<params>[^)]*)\)\s*(?::[^{]+)?\{\s*$/,
];
const NOT_METHODS = new Set(["if", "for", "while", "switch", "catch", "function", "return", "with"]);

function functionsOf(language, ts, text, path) {
  if (!text) return [];
  const found = [];
  if (language === "parsed" && ts) {
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1;
    const visit = (node, owner) => {
      let name = null;
      let fn = node;
      if (ts.isFunctionDeclaration(node) && node.name) name = node.name.text;
      if ((ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) && node.name) name = `${owner}.${node.name.getText(source)}`;
      if (ts.isConstructorDeclaration(node)) name = `${owner}.constructor`;
      const initializer = node.initializer;
      const holdsFunction = initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer));
      if (holdsFunction && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) name = node.name.text;
      if (holdsFunction && ts.isPropertyDeclaration(node)) name = `${owner}.${node.name.getText(source)}`;
      if (holdsFunction && ts.isPropertyAssignment(node)) name = node.name.getText(source);
      if (holdsFunction) fn = initializer;
      if (name) {
        const exported = (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;
        const params = fn.parameters.map((p) => p.getText(source)).join(", ");
        found.push({ id: name, line: lineOf(node.getStart(source)), endLine: lineOf(node.end), exported, params });
      }
      const nextOwner = ts.isClassLike(node) && node.name ? node.name.text : owner;
      ts.forEachChild(node, (child) => visit(child, nextOwner));
    };
    visit(source, "(anonymous class)");
    return found;
  }
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const match = DECLARATIONS.map((re) => line.match(re)).find(Boolean);
    if (!match || NOT_METHODS.has(match.groups.name)) return;
    const { indent, exported, name, params } = match.groups;
    found.push({ id: name, line: i + 1, endLine: lines.length, indent: indent.length, exported: Boolean(exported), params: params.trim() });
  });
  for (const [i, fn] of found.entries()) {
    const next = found.slice(i + 1).find((other) => other.indent <= fn.indent);
    if (next) fn.endLine = next.line - 1;
    const closing = lines.slice(fn.line, fn.endLine).findIndex((line) => line.startsWith(`${" ".repeat(fn.indent)}}`));
    if (closing >= 0) fn.endLine = fn.line + closing + 1;
    if (lines[fn.line - 1].trimEnd().endsWith(";")) fn.endLine = fn.line;
  }
  return found;
}

function innermost(functions, line) {
  const containing = functions.filter((fn) => fn.line <= line && line <= fn.endLine);
  containing.sort((a, b) => a.endLine - a.line - (b.endLine - b.line));
  return containing[0];
}

function callText(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < Math.min(text.length, openIndex + 3000); i++) {
    if ("([{".includes(text[i])) depth++;
    if (")]}".includes(text[i])) depth--;
    if (depth === 0) return text.slice(openIndex + 1, i);
  }
  return text.slice(openIndex + 1, openIndex + 3000);
}

function splitArgs(inner) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote && inner[i - 1] !== "\\") quote = null;
      continue;
    }
    if ("\"'`".includes(ch)) quote = ch;
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  return parts.filter(Boolean);
}

function objectKeys(objectText) {
  const keys = [];
  for (const part of splitArgs(callText(objectText, 0))) {
    if (part.startsWith("...")) return null;
    const key = part.match(/^["']?([\w$]+)["']?\s*(?::|\(|$)/);
    if (!key) return null;
    keys.push(key[1]);
  }
  return keys;
}

export function scanEffects(text, startLine, patterns) {
  const effects = [];
  for (const pattern of patterns) {
    for (const match of text.matchAll(new RegExp(pattern.regex, "g"))) {
      const end = match.index + match[0].length;
      const call = text[end - 1] === "(" ? callText(text, end - 1) : "";
      const parts = splitArgs(call);

      const [targetRule, fixedTarget] = pattern.target.split(":");
      let target = fixedTarget;
      if (targetRule === "capture") target = match.slice(1).find((group) => group !== undefined) ?? "";
      if (targetRule === "string-arg") target = call.match(/["'`]([\w-]+)["'`]/)?.[1] ?? "not readable automatically";
      if (targetRule === "first-arg") target = (parts[0] ?? "").replace(/^[`'"]|[`'"]$/g, "").slice(0, 80);
      if (targetRule === "receiver") {
        const chain = text.slice(Math.max(0, match.index - 200), match.index + match[0].lastIndexOf(".")).split(/[;{}]/).pop();
        const collection = [...chain.matchAll(/collection\(\s*["'`]([\w-]+)/g)].pop();
        target = collection?.[1] ?? chain.match(/([A-Za-z_$][\w$]*)\s*(?:\([^()]*\))?\s*$/)?.[1] ?? "not readable automatically";
      }

      const [methodRule, fixedMethod] = (pattern.method ?? "").split(":");
      let method = fixedMethod;
      if (methodRule === "capture") method = match[1].toUpperCase();
      if (methodRule === "command") method = match[1];
      if (methodRule === "option") method = call.match(/method\s*:\s*["'`](\w+)/)?.[1].toUpperCase() ?? "GET";

      let kind = pattern.kind;
      if (kind === "api-read" && methodRule === "command" && WRITE_COMMANDS.some((prefix) => method.startsWith(prefix))) kind = "api-write";
      if (kind === "api-read" && WRITE_METHODS.includes(method)) kind = "api-write";

      const line = startLine + (text.slice(0, match.index).match(/\n/g)?.length ?? 0);
      const effect = { kind, target, line, match: match[0] };
      if (method) effect.method = method;
      if (pattern.fields) {
        effect.fields = null;
        const preferred = call.match(/(?:\$set|\bdata|\bbody|\bjson)\s*:\s*(?:JSON\.stringify\(\s*)?(\{)/);
        const candidate = kind.startsWith("api") ? parts[1] : parts.filter((part) => part.startsWith("{")).pop();
        if (candidate?.startsWith("{")) effect.fields = objectKeys(candidate);
        if (preferred) effect.fields = objectKeys(call.slice(preferred.index + preferred[0].length - 1));
      }
      effects.push(effect);
    }
  }
  return effects;
}

const signature = (effect) => `${effect.kind}|${effect.target}|${effect.method ?? ""}`;

function compareEffects(now, before) {
  const nowKeys = new Set(now.map(signature));
  const beforeKeys = new Set(before.map(signature));
  const kept = new Set();
  const result = [];
  for (const effect of now) {
    const key = signature(effect);
    if (kept.has(key)) continue;
    kept.add(key);
    result.push({ ...effect, delta: beforeKeys.has(key) ? "none" : "new" });
  }
  for (const effect of before) {
    const key = signature(effect);
    if (nowKeys.has(key) || kept.has(key)) continue;
    kept.add(key);
    result.push({ ...effect, delta: "gone", side: "old" });
  }
  return result.map(({ match, ...effect }) => effect);
}

function unclassifiedCalls(lines, effects, localNames, ignore) {
  const calls = [];
  let total = 0;
  for (const { line, text } of lines) {
    const effectText = effects.filter((effect) => effect.line === line).map((effect) => effect.match).join(" ");
    const code = text.replace(/\/\/.*$/, "").replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    for (const match of code.matchAll(/(?<![\w$.])(?<!function\s+)([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g)) {
      const name = match[1];
      const segments = name.split(".");
      if (ignore.has(segments[0]) || ignore.has(segments[segments.length - 1])) continue;
      total++;
      if (localNames.has(segments[segments.length - 1]) || effectText.includes(name)) continue;
      if (!calls.some((call) => call.call === `${name}(...)`)) calls.push({ call: `${name}(...)`, line });
    }
  }
  return { calls, total };
}

function importers(repo, head, path) {
  const stem = basename(path).replace(/\.[^.]+$/, "");
  const name = stem === "index" ? basename(dirname(path)) : stem;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = `(from|require\\(|import\\()[[:space:]]*['"]([^'"]*/)?${escaped}(\\.[a-z]+)?['"]`;
  return grepFiles(repo, head, ["-E", pattern]).filter((file) => file !== path);
}

function show(repo, ref, path) {
  try {
    return git(repo, ["show", `${ref}:${path}`]);
  } catch {
    return "";
  }
}

const STATUS = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "added", T: "modified" };

export function detectRange(repo, base) {
  if (!git(repo, ["status", "--porcelain"]).trim()) {
    if (base) return { base, head: "HEAD" };
    const name = execFileSync("bash", [fileURLToPath(BASE_SCRIPT), "--fetch"], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return { base: git(repo, ["remote"]).trim() ? `origin/${name}` : name, head: "HEAD" };
  }
  const scratch = mkdtempSync(join(tmpdir(), "review-index-"));
  const index = join(scratch, "index");
  copyFileSync(resolve(repo, git(repo, ["rev-parse", "--git-path", "index"]).trim()), index);
  const env = { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: "review", GIT_AUTHOR_EMAIL: "review@local", GIT_COMMITTER_NAME: "review", GIT_COMMITTER_EMAIL: "review@local" };
  git(repo, ["add", "-A"], env);
  const tree = git(repo, ["write-tree"], env).trim();
  const head = git(repo, ["commit-tree", tree, "-p", "HEAD", "-m", "uncommitted changes"], env).trim();
  rmSync(scratch, { recursive: true });
  const branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  return { base: base ?? "HEAD", head, branch: `${branch}, uncommitted changes` };
}

export function changedFiles(repo, base, head) {
  return git(repo, ["diff", "--name-status", "-M", `${base}...${head}`]).split("\n").filter(Boolean).map((line) => {
    const [code, first, second] = line.split("\t");
    return { status: STATUS[code[0]] ?? "modified", path: second ?? first, oldPath: second ? first : undefined };
  });
}

export function collect({ repo, base, head, branch }) {
  const signals = loadSignals(repo);
  let ts = null;
  for (const from of [join(repo, "package.json"), import.meta.url]) {
    try {
      ts = createRequire(from)("typescript");
      break;
    } catch {}
  }
  const ignore = new Set(signals.ignoreCalls);
  const range = `${base}...${head}`;
  const skipTests = signals.skip.tests.map((p) => new RegExp(p));
  const skipOther = signals.skip.other.map((p) => new RegExp(p));
  const entries = changedFiles(repo, base, head);
  const tests = entries.filter((e) => skipTests.some((re) => re.test(e.path))).map((e) => e.path);
  const other = entries.filter((e) => !tests.includes(e.path) && skipOther.some((re) => re.test(e.path))).map((e) => e.path);
  const reviewed = entries.filter((e) => !tests.includes(e.path) && !other.includes(e.path));

  const files = reviewed.map((entry) => {
    const ext = extname(entry.path).toLowerCase();
    let language = "document";
    if (signals.code.parsed.includes(ext)) language = "parsed";
    if (signals.code.approximate.includes(ext)) language = "approximate";
    const paths = entry.oldPath ? [entry.oldPath, entry.path] : [entry.path];
    const patch = git(repo, ["diff", "-U0", "-M", range, "--", ...paths]);
    const hunks = parsePatch(patch);
    const newText = entry.status === "deleted" ? "" : show(repo, head, entry.path);
    const oldText = entry.status === "added" ? "" : show(repo, base, entry.oldPath ?? entry.path);
    const addedLines = hunks.flatMap((hunk) => hunk.added);
    const removedLines = hunks.flatMap((hunk) => hunk.removed);
    const file = { path: entry.path, status: entry.status, added: addedLines.length, removed: removedLines.length, language };
    if (entry.oldPath) file.oldPath = entry.oldPath;

    const reasons = [];
    for (const rule of signals.paths) {
      if (!new RegExp(rule.path).test(entry.path)) continue;
      const level = signals.kinds[rule.kind].level;
      if (!rule.line) {
        reasons.push({ rule: rule.kind, level, text: rule.text, line: hunks[0]?.start ?? 1 });
        continue;
      }
      const hits = [...addedLines, ...removedLines].map((l) => ({ line: l.line, name: l.text.match(new RegExp(rule.line))?.[1] })).filter((hit) => hit.name);
      if (hits.length) reasons.push({ rule: rule.kind, level, text: `${rule.text}: ${[...new Set(hits.map((hit) => hit.name))].join(", ")}`, line: hits[0].line });
    }

    file.functions = [];
    file.functionsTotal = null;
    if (language === "document") {
      const names = new Set();
      if (ext === ".md") {
        const changed = [...addedLines.map((l) => ({ line: l.line, source: newText })), ...removedLines.map((l) => ({ line: l.line, source: oldText }))];
        for (const { line, source } of changed) {
          const heading = source.split("\n").slice(0, line).reverse().find((l) => /^#{1,6}\s/.test(l));
          names.add(heading?.trim() ?? "(top of file)");
        }
      }
      if (KEYED_FILES.includes(ext)) {
        for (const { text } of [...addedLines, ...removedLines]) {
          const key = text.match(/^\s*"([^"]+)"\s*:/) ?? text.match(/^\s*([\w.-]+)\s*[:=]/);
          if (key) names.add(key[1]);
        }
      }
      if (!names.size) hunks.forEach((hunk) => names.add(hunk.context.trim() || "(top of file)"));
      file.sections = [...names];
    }

    const patterns = signals.effects.filter((p) => !p.ext || p.ext.includes(ext));
    if (language === "approximate") {
      const byName = new Map();
      for (const hunk of hunks) {
        const named = hunk.context.match(/(?:def|func|fun|function|class|fn|sub)\s+(?:\([^)]*\)\s*)?([\w.]+)/);
        const id = named?.[1] ?? (hunk.context.trim().slice(0, 60) || OUTSIDE);
        const group = byName.get(id) ?? { id, line: hunk.start, added: [], removed: [] };
        group.added.push(...hunk.added);
        group.removed.push(...hunk.removed);
        byName.set(id, group);
      }
      file.functions = [...byName.values()].map((group) => {
        const now = group.added.flatMap((l) => scanEffects(l.text, l.line, patterns));
        const before = group.removed.flatMap((l) => scanEffects(l.text, l.line, patterns));
        const { calls, total } = unclassifiedCalls(group.added, now, new Set(), ignore);
        return { id: group.id, line: group.line, endLine: null, state: "changed", rangeSource: "approximate", exported: false, effects: compareEffects(now, before), unclassified: calls, callsTotal: total };
      });
      file.rangeSource = "approximate";
    }

    if (language === "parsed") {
      const functionPatterns = patterns.filter((p) => p.scope === "function");
      const linePatterns = patterns.filter((p) => p.scope === "changed-lines");
      const newFunctions = functionsOf(language, ts, newText, entry.path);
      const oldFunctions = functionsOf(language, ts, oldText, entry.oldPath ?? entry.path);
      const touched = new Map();
      const touch = (fn, lineEntry, side) => {
        const id = fn?.id ?? OUTSIDE;
        const group = touched.get(id) ?? { id, added: [], removed: [] };
        group[side].push(lineEntry);
        touched.set(id, group);
      };
      addedLines.forEach((l) => touch(innermost(newFunctions, l.line), l, "added"));
      removedLines.forEach((l) => touch(innermost(oldFunctions, l.line), l, "removed"));

      file.rangeSource = ts ? "parser" : "approximate";
      const newSource = newText.split("\n");
      const oldSource = oldText.split("\n");
      const localNames = new Set(newFunctions.map((fn) => fn.id.split(".").pop()));
      const functions = [...touched.values()].map((group) => {
        const now = newFunctions.find((fn) => fn.id === group.id);
        const before = oldFunctions.find((fn) => fn.id === group.id);
        let nowEffects = group.added.flatMap((l) => scanEffects(l.text, l.line, functionPatterns));
        let beforeEffects = group.removed.flatMap((l) => scanEffects(l.text, l.line, functionPatterns));
        if (now) nowEffects = scanEffects(newSource.slice(now.line - 1, now.endLine).join("\n"), now.line, functionPatterns);
        if (before) beforeEffects = scanEffects(oldSource.slice(before.line - 1, before.endLine).join("\n"), before.line, functionPatterns);
        nowEffects.push(...group.added.flatMap((l) => scanEffects(l.text, l.line, linePatterns)));
        beforeEffects.push(...group.removed.flatMap((l) => scanEffects(l.text, l.line, linePatterns)));
        const { calls, total } = unclassifiedCalls(group.added, nowEffects, localNames, ignore);
        let state = oldText ? "changed" : "new";
        if (!before && group.id !== OUTSIDE) state = "new";
        if (!now && group.id !== OUTSIDE) state = "removed";
        const located = now ?? before;
        return {
          id: group.id,
          line: located?.line ?? group.added[0]?.line ?? group.removed[0].line,
          endLine: located?.endLine ?? null,
          state,
          rangeSource: file.rangeSource,
          exported: Boolean(located?.exported),
          paramsChanged: Boolean(now && before && now.params !== before.params),
          effects: compareEffects(nowEffects, beforeEffects),
          unclassified: calls,
          callsTotal: total,
        };
      });
      file.functions = functions.filter((fn) => fn.id !== OUTSIDE || fn.effects.length || fn.unclassified.length);
      file.functionsTotal = newFunctions.length;
    }

    if (language !== "document") {
      const fileImporters = language === "parsed" ? importers(repo, head, entry.path) : [];
      file.usedBy = { count: fileImporters.length, sample: fileImporters.slice(0, 3) };
      for (const fn of file.functions) {
        const name = fn.id.split(".").pop();
        const users = fn.exported && fileImporters.length ? grepFiles(repo, head, ["-w", "-F", name]).filter((f) => fileImporters.includes(f)) : [];
        fn.usedBy = { count: users.length, sample: users.slice(0, 3), local: !fn.exported };
        for (const effect of fn.effects) {
          const kind = signals.kinds[effect.kind];
          const text = effect.delta === "gone" ? `no longer ${kind.text}: ${effect.target}` : `${kind.text}: ${effect.target}`;
          reasons.push({ rule: effect.kind, level: kind.level, text, line: effect.line, side: effect.side, function: fn.id });
        }
        if (fn.state === "removed" && fn.exported) {
          const stillUsed = grepFiles(repo, head, ["-w", "-F", name]).filter((f) => f !== entry.path);
          if (stillUsed.length) reasons.push({ rule: "removed-but-used", level: "look-closely", text: `removed function still named in other files (${stillUsed.length}): ${fn.id}`, line: fn.line, side: "old", function: fn.id });
        }
        if (fn.paramsChanged && fn.exported) reasons.push({ rule: "inputs-changed", level: "look-closely", text: `changed inputs of a shared function: ${fn.id}`, line: fn.line, function: fn.id });
      }
      if (entry.status === "deleted") {
        const stillImported = importers(repo, head, entry.path);
        if (stillImported.length) reasons.push({ rule: "deleted-but-imported", level: "look-closely", text: `deleted file still imported by other files (${stillImported.length})`, line: 1, side: "old" });
      }
      if (file.usedBy.count >= signals.normal.usedBy) reasons.push({ rule: "used-widely", level: "normal", text: `imported by ${file.usedBy.count} files`, line: 1 });
    }
    if (file.added + file.removed > signals.normal.changedLines) reasons.push({ rule: "large", level: "normal", text: `${file.added + file.removed} lines changed`, line: hunks[0]?.start ?? 1 });

    const unique = new Map();
    for (const reason of reasons) if (!unique.has(reason.text)) unique.set(reason.text, reason);
    file.reasons = [...unique.values()].sort((a, b) => signals.levels.indexOf(b.level) - signals.levels.indexOf(a.level));
    file.attention = file.reasons[0]?.level ?? "skim";

    const stem = basename(entry.path).replace(/\.[^.]+$/, "");
    file.testChanged = tests.find((test) => basename(test).replace(/\.[^.]+$/, "").replace(/\.(test|spec)$/, "").replace(/_test$/, "").replace(/^test_/, "").replace(/Tests?$/, "") === stem) ?? null;
    file.patchHash = createHash("sha256").update(patch).digest("hex").slice(0, 16);
    return file;
  });

  let headName = head;
  try {
    headName = git(repo, ["rev-parse", "--abbrev-ref", head]).trim() || head;
  } catch {}
  return { base, head, branch: branch ?? headName, repo, parser: ts ? `typescript ${ts.version}` : "none", skipped: { tests, other }, files };
}

export function annotateFlow(flow, facts, signals) {
  const byRef = new Map();
  for (const file of facts.files) for (const fn of file.functions) byRef.set(`${file.path}#${fn.id}`, { file, fn });
  const byPath = new Map(facts.files.map((file) => [file.path, file]));
  const problems = [];
  const attached = new Set();
  const badgeOrder = Object.values(signals.kinds).map((kind) => kind.badge).filter(Boolean);

  for (const node of flow.nodes ?? []) {
    const effects = [];
    let strong = false;
    for (const ref of node.symbols ?? []) {
      const hit = byRef.get(ref);
      const file = byPath.get(ref);
      if (!hit && !file) {
        problems.push(`step "${node.label}" names ${ref}, which is not a changed function or file`);
        continue;
      }
      if (file) {
        file.functions.forEach((fn) => attached.add(`${file.path}#${fn.id}`));
        effects.push(...file.functions.flatMap((fn) => fn.effects));
        strong ||= file.attention === "look-closely";
        continue;
      }
      attached.add(ref);
      effects.push(...hit.fn.effects);
    }
    const kinds = new Set(effects.filter((effect) => effect.delta !== "gone").map((effect) => effect.kind));
    const badges = [...new Set([...kinds].map((kind) => signals.kinds[kind].badge).filter(Boolean))];
    badges.sort((a, b) => badgeOrder.indexOf(a) - badgeOrder.indexOf(b));
    strong ||= [...kinds].some((kind) => signals.kinds[kind].level === "look-closely");
    if (badges.length) node.badges = badges;
    if (strong) node.emphasis = "strong";
  }

  for (const [ref, { fn }] of byRef) {
    const serious = fn.effects.some((effect) => signals.kinds[effect.kind].level === "look-closely");
    if (serious && !attached.has(ref)) problems.push(`${ref} has a look-closely effect but no step in the flowchart`);
  }
  return { flow, problems };
}

function writeOut(data) {
  const text = JSON.stringify(data, null, 2) + "\n";
  const out = arg("--out");
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flowFile = arg("--annotate-flow");
  if (flowFile) {
    const facts = JSON.parse(readFileSync(arg("--facts"), "utf8"));
    const { flow, problems } = annotateFlow(JSON.parse(readFileSync(flowFile, "utf8")), facts, loadSignals(facts.repo));
    writeOut(flow);
    if (problems.length) {
      process.stderr.write(problems.map((problem) => `coverage: ${problem}`).join("\n") + "\n");
      process.exit(1);
    }
  } else {
    const repo = resolve(arg("--repo") ?? ".");
    const base = arg("--base");
    const head = arg("--head");
    const range = base && head ? { base, head } : detectRange(repo, base);
    writeOut(collect({ repo, ...range }));
  }
}
