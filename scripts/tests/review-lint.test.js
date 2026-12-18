const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, symlinkSync, mkdirSync, realpathSync } = require('node:fs');
const { homedir, tmpdir } = require('node:os');
const path = require('node:path');
const { git, write, commit } = require('./helpers/git-fixture');

const LINT = path.join(__dirname, '..', '..', 'skills', 'review-walkthrough', 'scripts', 'lint.mjs');
const STANDARD = path.join(homedir(), '.claude', 'tb', 'lint');
const STANDARD_ESLINT = path.join(STANDARD, 'node_modules', '.bin', 'eslint');
const NO_STANDARD = !existsSync(STANDARD_ESLINT) && 'standard linter not installed yet (run lint.mjs once)';

function repoWith(files) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'review-lint-')));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 't@t']);
  git(dir, ['config', 'user.name', 't']);
  write(dir, '.gitignore', 'node_modules\n');
  write(dir, 'README.md', '# x\n');
  commit(dir, 'base');
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  return dir;
}

function lint(repo, ...args) {
  return execFileSync('node', [LINT, '--repo', repo, ...args], { encoding: 'utf8', env: { ...process.env, TB_LINT_HOME: STANDARD } });
}

test('review-lint', async (t) => {
  await t.test('no code files: one line, nothing touched', () => {
    const repo = repoWith({ 'docs.md': '# docs\n' });
    assert.equal(lint(repo), 'Linter: nothing to lint in the change.\n');
  });

  await t.test('a missing tool is one line and never blocks', () => {
    const repo = repoWith({ 'tool.py': 'import os\n' });
    const bin = mkdtempSync(path.join(tmpdir(), 'review-lint-bin-'));
    symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), path.join(bin, 'git'));
    const out = execFileSync(process.execPath, [LINT, '--repo', repo], { encoding: 'utf8', env: { ...process.env, PATH: bin } });
    assert.equal(out, 'Linter: did not run.\nPython: ruff is not installed; skipped.\n');
  });

  await t.test('a project ESLint setup that is not installed is skipped with a line', () => {
    const repo = repoWith({ 'eslint.config.js': 'export default [];\n', 'code.js': 'let a = 1;\n' });
    assert.match(lint(repo), /the project has an ESLint setup but eslint is not installed in this checkout; skipped\./);
  });

  await t.test('without a project setup the standard rules fix code files and leave tests alone', { skip: NO_STANDARD }, () => {
    const repo = repoWith({
      'code.ts': 'export function f(x: unknown) {\n  if (!!x) {\n    return 1;\n  }\n  const unused = 2;\n  return x ? 1 : x === 0 ? 2 : 3;\n}\n',
      'code.test.ts': 'if (!!x) {}\n',
    });
    const out = lint(repo, '--out', path.join(repo, '..', `${path.basename(repo)}.json`));
    assert.match(out, /^Linter \(standard ESLint rules\): fixed 1 thing in 1 file; 2 left\./);
    assert.match(out, /code\.ts:5 {2}error {2}'unused' is assigned a value but never used/);
    assert.match(out, /code\.ts:6 {2}warning {2}Do not nest ternary expressions\. \(no-nested-ternary\)/);
    assert.match(readFileSync(path.join(repo, 'code.ts'), 'utf8'), /if \(x\) \{/);
    assert.equal(readFileSync(path.join(repo, 'code.test.ts'), 'utf8'), 'if (!!x) {}\n');
    const report = JSON.parse(readFileSync(path.join(repo, '..', `${path.basename(repo)}.json`), 'utf8'));
    assert.deepEqual(report.fixedFiles, ['code.ts']);
  });

  await t.test('a project ESLint setup uses only its own rules, tests included, on committed changes', { skip: NO_STANDARD }, () => {
    const repo = repoWith({
      'package.json': '{ "type": "module" }\n',
      'eslint.config.js': 'export default [{ rules: { "prefer-const": "error", "no-unused-vars": "error" } }];\n',
      'code.js': 'export function f(x) {\n  let y = x;\n  const unused = !!x;\n  return y;\n}\n',
      'code.test.js': 'let t = 1;\nexport { t };\n',
    });
    commit(repo, 'feature');
    mkdirSync(path.join(repo, 'node_modules', '.bin'), { recursive: true });
    symlinkSync(STANDARD_ESLINT, path.join(repo, 'node_modules', '.bin', 'eslint'));
    const out = lint(repo, '--base', 'HEAD~1');
    assert.match(out, /^Linter \(the project's ESLint\): fixed 2 things in 2 files; 1 left\./);
    assert.match(out, /code\.js:3 {2}error {2}'unused' is assigned a value but never used\. \(no-unused-vars\)/);
    assert.doesNotMatch(out, /no-extra-boolean-cast/);
    assert.match(readFileSync(path.join(repo, 'code.js'), 'utf8'), /const y = x;/);
    assert.equal(readFileSync(path.join(repo, 'code.test.js'), 'utf8'), 'const t = 1;\nexport { t };\n');
  });
});
