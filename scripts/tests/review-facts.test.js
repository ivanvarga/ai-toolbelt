const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeRepo, globalTypescript, linkTypescript, git, write } = require('./helpers/git-fixture');

const FACTS = '../../skills/review-walkthrough/scripts/facts.mjs';

function file(facts, path) {
  return facts.files.find((f) => f.path === path);
}

function fn(facts, path, id) {
  return file(facts, path).functions.find((f) => f.id === id);
}

function reasons(facts, path) {
  return file(facts, path).reasons.map((r) => r.text);
}

test('review-facts', async (t) => {
  const { collect, annotateFlow, loadSignals, parsePatch, detectRange } = await import(FACTS);
  const repo = makeRepo();
  const facts = collect({ repo, base: 'base', head: 'HEAD' });
  const order = 'src/orders/cancel-order.ts';

  await t.test('test files are skipped and linked to their file', () => {
    assert.deepEqual(facts.skipped.tests, ['src/orders/cancel-order.test.ts']);
    assert.ok(!facts.files.some((f) => f.path.includes('.test.')));
    assert.equal(file(facts, order).testChanged, 'src/orders/cancel-order.test.ts');
  });

  await t.test('database write with literal fields, marked new', () => {
    const effect = fn(facts, order, 'cancelOrder').effects.find((e) => e.kind === 'db-write');
    assert.equal(effect.target, 'orders');
    assert.deepEqual(effect.fields, ['status', 'cancelledAt']);
    assert.equal(effect.delta, 'new');
    assert.equal(effect.line, 8);
  });

  await t.test('outside call with method and sent fields', () => {
    const effect = fn(facts, order, 'cancelOrder').effects.find((e) => e.kind === 'api-write');
    assert.equal(effect.method, 'POST');
    assert.match(effect.target, /\/v1\/refunds$/);
    assert.deepEqual(effect.fields, ['orderId', 'amount']);
  });

  await t.test('new environment name is a settings effect', () => {
    assert.ok(fn(facts, order, 'cancelOrder').effects.some((e) => e.kind === 'settings' && e.target === 'PAYMENTS_URL'));
  });

  await t.test('removed function keeps its effect as gone and is flagged while still used', () => {
    const removed = fn(facts, order, 'markCancelled');
    assert.equal(removed.state, 'removed');
    assert.equal(removed.effects[0].delta, 'gone');
    assert.ok(reasons(facts, order).some((r) => r === 'removed function still named in other files (1): markCancelled'));
    assert.ok(reasons(facts, order).includes('no longer writes to database: orders'));
  });

  await t.test('new function, changed inputs and unchecked calls', () => {
    assert.equal(fn(facts, order, 'canCancel').state, 'new');
    assert.ok(reasons(facts, order).includes('changed inputs of a shared function: cancelOrder'));
    assert.deepEqual(fn(facts, order, 'cancelOrder').unclassified, [{ call: 'audit.record(...)', line: 10 }]);
  });

  await t.test('attention levels come from rules', () => {
    assert.equal(file(facts, order).attention, 'look-closely');
    assert.equal(file(facts, 'README.md').attention, 'skim');
    assert.equal(file(facts, 'migrations/001-refunds.sql').attention, 'look-closely');
    assert.ok(reasons(facts, 'package.json').includes('dependencies changed: left-pad, stripe'));
    assert.ok(reasons(facts, 'src/old-helper.ts').includes('deleted file still imported by other files (1)'));
  });

  await t.test('documents list changed sections instead of functions', () => {
    assert.deepEqual(file(facts, 'README.md').sections, ['## Orders']);
    assert.deepEqual(file(facts, 'README.md').functions, []);
  });

  await t.test('used-by counts importing files', () => {
    assert.equal(file(facts, order).usedBy.count, 1);
    assert.equal(fn(facts, order, 'cancelOrder').usedBy.count, 1);
  });

  await t.test('patch parser numbers added and removed lines', () => {
    const hunks = parsePatch('@@ -2,2 +2,3 @@ function f\n-old\n+new\n+more\n');
    assert.deepEqual(hunks[0].removed, [{ line: 2, text: 'old' }]);
    assert.deepEqual(hunks[0].added, [{ line: 2, text: 'new' }, { line: 3, text: 'more' }]);
    assert.equal(hunks[0].context, 'function f');
  });

  await t.test('without typescript the function list is approximate', () => {
    assert.equal(facts.parser, 'none');
    assert.equal(file(facts, order).rangeSource, 'approximate');
  });

  const ts = globalTypescript();
  await t.test('with the project typescript the function list comes from the parser', { skip: !ts && 'typescript not installed globally' }, () => {
    linkTypescript(repo, ts);
    const parsed = collect({ repo, base: 'base', head: 'HEAD' });
    assert.match(parsed.parser, /^typescript /);
    assert.equal(file(parsed, order).rangeSource, 'parser');
    assert.deepEqual(file(parsed, order).functions.map((f) => f.id), file(facts, order).functions.map((f) => f.id));
    assert.equal(fn(parsed, order, 'cancelOrder').endLine, 12);
  });

  await t.test('without a range a clean checkout is compared with its base branch', () => {
    assert.deepEqual(detectRange(repo), { base: 'main', head: 'HEAD' });
  });

  await t.test('without a range uncommitted work is reviewed, untracked included, ignored left out', () => {
    const dirty = makeRepo();
    write(dirty, 'README.md', '# Shop\n\n## Orders\n\nUncommitted text.\n');
    write(dirty, 'src/staged.ts', 'export const staged = 1;\n');
    git(dirty, ['add', 'src/staged.ts']);
    write(dirty, 'src/untracked.ts', 'export const untracked = 1;\n');
    write(dirty, 'node_modules/x/index.js', 'module.exports = 1;\n');
    const statusBefore = git(dirty, ['status', '--porcelain']);

    const range = detectRange(dirty);
    const uncommitted = collect({ repo: dirty, ...range });
    assert.equal(range.base, 'HEAD');
    assert.equal(uncommitted.branch, 'feature/cancel, uncommitted changes');
    assert.deepEqual(uncommitted.files.map((f) => f.path).sort(), ['README.md', 'src/staged.ts', 'src/untracked.ts']);
    assert.equal(file(uncommitted, 'src/untracked.ts').status, 'added');
    assert.equal(git(dirty, ['status', '--porcelain']), statusBefore);
  });

  await t.test('with a base, uncommitted work is reviewed on top of the branch', () => {
    const dirty = makeRepo();
    assert.deepEqual(detectRange(dirty, 'base'), { base: 'base', head: 'HEAD' });
    write(dirty, 'src/untracked.ts', 'export const untracked = 1;\n');
    const range = detectRange(dirty, 'base');
    assert.equal(range.base, 'base');
    const paths = collect({ repo: dirty, ...range }).files.map((f) => f.path);
    assert.ok(paths.includes('src/untracked.ts'));
    assert.ok(paths.includes(order));
  });

  await t.test('flowchart badges, emphasis and coverage', () => {
    const signals = loadSignals(repo);
    const flow = {
      type: 'flowchart',
      nodes: [
        { id: 'check', label: 'Can it be cancelled?', symbols: [`${order}#canCancel`] },
        { id: 'cancel', label: 'Cancel the order', symbols: [`${order}#cancelOrder`, `${order}#markCancelled`] },
      ],
    };
    const { flow: annotated, problems } = annotateFlow(structuredClone(flow), facts, signals);
    assert.deepEqual(problems, []);
    assert.deepEqual(annotated.nodes[1].badges, ['[DB write]', '[calls out]', '[settings]']);
    assert.equal(annotated.nodes[1].emphasis, 'strong');
    assert.equal(annotated.nodes[0].badges, undefined);

    const missing = annotateFlow({ type: 'flowchart', nodes: [{ id: 'x', label: 'x', symbols: [`${order}#nope`] }] }, facts, signals);
    assert.ok(missing.problems.some((p) => p.includes('#nope')));
    assert.ok(missing.problems.some((p) => p.includes(`${order}#cancelOrder has a look-closely effect`)));
  });
});
