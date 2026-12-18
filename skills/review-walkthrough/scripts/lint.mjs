#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { changedFiles, detectRange, loadSignals } from "./facts.mjs";

const STANDARD_DIR = process.env.TB_LINT_HOME ?? join(homedir(), ".claude", "tb", "lint");
const TEMPLATE_DIR = fileURLToPath(new URL("./lint/", import.meta.url));
const SCRIPT_EXTENSIONS = [".js", ".cjs", ".mjs", ".jsx", ".ts", ".cts", ".mts", ".tsx"];
const ESLINT_CONFIGS = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts", ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", ".eslintrc.yaml"];
const BIOME_CONFIGS = ["biome.json", "biome.jsonc"];
const RUFF_CONFIGS = ["ruff.toml", ".ruff.toml"];

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 5 * 60 * 1000 });
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function eslint(repo, { name, bin, configArgs, fixArgs }) {
  return {
    name,
    check(files) {
      const result = run(bin, [...configArgs, "--format", "json", ...files], repo);
      if (result.status === 2 || !result.stdout.trim().startsWith("[")) throw new Error(result.stderr || result.stdout || String(result.error));
      return JSON.parse(result.stdout).flatMap((report) => report.messages.filter((message) => message.ruleId || message.fatal).map((message) => ({
        path: relative(repo, report.filePath),
        line: message.line ?? 1,
        rule: message.ruleId ?? "parse error",
        message: message.message,
        severity: message.severity === 2 ? "error" : "warning",
      })));
    },
    fix(files) {
      run(bin, [...configArgs, "--fix", ...fixArgs, ...files], repo);
    },
  };
}

function biome(repo, bin) {
  return {
    name: "the project's Biome",
    check(files) {
      const result = run(bin, ["lint", "--reporter=github", ...files], repo);
      if (result.error || result.status > 1) throw new Error(result.stderr || String(result.error));
      return [...result.stdout.matchAll(/^::(error|warning|notice) title=([^,]*),file=([^,]*),line=(\d+)[^:]*::(.*)$/gm)].map(([, severity, rule, path, line, message]) => ({
        path: relative(repo, resolve(repo, path)),
        line: Number(line),
        rule,
        message,
        severity: severity === "error" ? "error" : "warning",
      }));
    },
    fix(files) {
      run(bin, ["lint", "--write", ...files], repo);
    },
  };
}

function ruff(name, repo, configArgs) {
  return {
    name,
    check(files) {
      const result = run("ruff", ["check", "--output-format", "json", ...configArgs, ...files], repo);
      if (!result.stdout.trim().startsWith("[")) throw new Error(result.stderr || String(result.error));
      return JSON.parse(result.stdout).map((problem) => ({
        path: relative(repo, resolve(repo, problem.filename)),
        line: problem.location?.row ?? 1,
        rule: problem.code ?? problem.name,
        message: problem.message,
        severity: "error",
      }));
    },
    fix(files) {
      run("ruff", ["check", "--fix", ...configArgs, ...files], repo);
    },
  };
}

function gofmt(repo) {
  return {
    name: "gofmt",
    check(files) {
      const result = run("gofmt", ["-l", ...files], repo);
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.split("\n").filter(Boolean).map((path) => ({ path, line: 1, rule: "gofmt", message: "not in the standard Go layout", severity: "error" }));
    },
    fix(files) {
      run("gofmt", ["-w", ...files], repo);
    },
  };
}

function standardEslint() {
  const wanted = readFileSync(join(TEMPLATE_DIR, "package.json"), "utf8");
  const marker = join(STANDARD_DIR, "installed.json");
  const bin = join(STANDARD_DIR, "node_modules", ".bin", "eslint");
  mkdirSync(STANDARD_DIR, { recursive: true });
  copyFileSync(join(TEMPLATE_DIR, "eslint.config.mjs"), join(STANDARD_DIR, "eslint.config.mjs"));
  if (existsSync(bin) && existsSync(marker) && readFileSync(marker, "utf8") === wanted) return bin;
  writeFileSync(join(STANDARD_DIR, "package.json"), wanted);
  const result = run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], STANDARD_DIR);
  if (result.status !== 0) return null;
  writeFileSync(marker, wanted);
  return bin;
}

export function lint(repo, range) {
  const signals = loadSignals(repo);
  const isTest = (path) => signals.skip.tests.some((pattern) => new RegExp(pattern).test(path));
  const isSkipped = (path) => signals.skip.other.some((pattern) => new RegExp(pattern).test(path));
  const files = changedFiles(repo, range.base, range.head).map((entry) => entry.path).filter((path) => existsSync(join(repo, path)) && !isSkipped(path));
  const has = (names) => names.some((name) => existsSync(join(repo, name)));
  const projectBin = (name) => join(repo, "node_modules", ".bin", name);
  const onPath = (command) => !run(command, ["--help"], repo).error;
  const packageJson = existsSync(join(repo, "package.json")) ? JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) : {};
  const pyproject = existsSync(join(repo, "pyproject.toml")) ? readFileSync(join(repo, "pyproject.toml"), "utf8") : "";
  const jobs = [];
  const notes = [];

  const scripts = files.filter((path) => SCRIPT_EXTENSIONS.includes(extname(path)));
  if (scripts.length && (has(ESLINT_CONFIGS) || packageJson.eslintConfig)) {
    if (existsSync(projectBin("eslint"))) jobs.push({ tool: eslint(repo, { name: "the project's ESLint", bin: projectBin("eslint"), configArgs: [], fixArgs: [] }), files: scripts });
    else notes.push("JavaScript and TypeScript: the project has an ESLint setup but eslint is not installed in this checkout; skipped.");
  } else if (scripts.length && has(BIOME_CONFIGS)) {
    if (existsSync(projectBin("biome"))) jobs.push({ tool: biome(repo, projectBin("biome")), files: scripts });
    else notes.push("JavaScript and TypeScript: the project has a Biome setup but biome is not installed in this checkout; skipped.");
  } else if (scripts.length) {
    const bin = standardEslint();
    const config = join(STANDARD_DIR, "eslint.config.mjs");
    if (bin) jobs.push({ tool: eslint(repo, { name: "standard ESLint rules", bin, configArgs: ["--config", config], fixArgs: ["--quiet"] }), files: scripts.filter((path) => !isTest(path)) });
    else notes.push(`JavaScript and TypeScript: the standard linter could not be installed in ${STANDARD_DIR}; skipped.`);
  }

  const python = files.filter((path) => extname(path) === ".py");
  const ruffProject = has(RUFF_CONFIGS) || pyproject.includes("[tool.ruff");
  if (python.length && !onPath("ruff")) notes.push("Python: ruff is not installed; skipped.");
  else if (python.length && ruffProject) jobs.push({ tool: ruff("ruff with the project's settings", repo, []), files: python });
  else if (python.length) jobs.push({ tool: ruff("ruff with its standard rules", repo, ["--isolated"]), files: python.filter((path) => !isTest(path)) });

  const go = files.filter((path) => extname(path) === ".go");
  if (go.length && !onPath("gofmt")) notes.push("Go: gofmt is not installed; skipped.");
  else if (go.length) jobs.push({ tool: gofmt(repo), files: go });

  const results = [];
  for (const job of jobs) {
    if (!job.files.length) continue;
    try {
      const before = job.tool.check(job.files);
      const contents = job.files.map((path) => readFileSync(join(repo, path), "utf8"));
      job.tool.fix(job.files);
      const problems = job.tool.check(job.files);
      const fixedFiles = job.files.filter((path, i) => readFileSync(join(repo, path), "utf8") !== contents[i]);
      results.push({ name: job.tool.name, fixed: Math.max(before.length - problems.length, fixedFiles.length), fixedFiles, problems });
    } catch (error) {
      notes.push(`${job.tool.name} could not run: ${error.message.trim().split("\n")[0]}; skipped.`);
    }
  }

  const fixed = results.reduce((sum, result) => sum + result.fixed, 0);
  const fixedFiles = results.flatMap((result) => result.fixedFiles);
  const problems = results.flatMap((result) => result.problems);
  let line = "Linter: nothing to lint in the change.";
  if (notes.length) line = "Linter: did not run.";
  if (results.length) line = `Linter (${results.map((result) => result.name).join(", ")}): fixed ${plural(fixed, "thing")} in ${plural(fixedFiles.length, "file")}; ${problems.length} left.`;
  return { line, notes, fixedFiles, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = realpathSync(resolve(arg("--repo") ?? "."));
  const base = arg("--base");
  const head = arg("--head");
  const report = lint(repo, base && head ? { base, head } : detectRange(repo, base));
  const out = arg("--out");
  if (out) writeFileSync(out, JSON.stringify(report, null, 2) + "\n");
  const problemLines = report.problems.map((problem) => `${problem.path}:${problem.line}  ${problem.severity}  ${problem.message} (${problem.rule})`);
  process.stdout.write([report.line, ...report.notes, ...problemLines].join("\n") + "\n");
}
