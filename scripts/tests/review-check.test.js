const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { makeRepo, write, commit } = require('./helpers/git-fixture');

const SCRIPTS = path.join(__dirname, '..', '..', 'skills', 'review-walkthrough', 'scripts');
const ORDER = 'src/orders/cancel-order.ts';
const ENV = { ...process.env, TB_REVIEW_NO_PANES: '1', MERMAID_VIEW_NO_OPEN: '1' };
const BUG = { trigger: 'the user taps cancel twice', result: 'the money is given back twice', at: `${ORDER}:12`, label: 'confirmed' };

function words(facts) {
  return {
    tldr: 'Orders can now be cancelled with the money given back.',
    terms: { refund: 'giving the customer their money back' },
    files: facts.files.map((file) => ({
      path: file.path,
      purpose: 'It holds the steps for this part of the shop.',
      changed: 'Small changes in this file.',
      check: [],
      nodes: [],
      functions: Object.fromEntries(file.functions.map((fn) => [fn.id, { does: 'Does its job.' }])),
    })),
  };
}

function review(dir, ...args) {
  return execFileSync('node', [path.join(SCRIPTS, 'cards.mjs'), ...args, '--dir', dir], { encoding: 'utf8', env: ENV });
}

function state(dir) {
  return JSON.parse(readFileSync(path.join(dir, 'walkthrough-state.json'), 'utf8'));
}

test('review-check', async (t) => {
  const { collect } = await import(path.join(SCRIPTS, 'facts.mjs'));
  const { checkWords } = await import(path.join(SCRIPTS, 'cards.mjs'));
  const repo = makeRepo();
  const facts = collect({ repo, base: 'base', head: 'HEAD' });

  await t.test('plain words pass', () => {
    assert.deepEqual(checkWords(facts, words(facts), null), []);
  });

  const failing = [
    ['banned word', (w) => (w.files[0].changed = 'The executor did this.'), /uses "executor", say "builder"/],
    ['unknown backticked name', (w) => (w.files[0].changed = 'It calls `makeRefund`.'), /`makeRefund` is not a changed function or file/],
    ['code word outside backticks', (w) => (w.files[0].changed = 'It now calls cancelOrder first.'), /"cancelOrder" is a code word/],
    ['file name outside backticks', (w) => (w.files[0].changed = 'See package.json for it.'), /file name "package.json" must be in backticks/],
    ['long sentence', (w) => (w.files[0].changed = Array(30).fill('word').join(' ') + '.'), /sentence longer than 25 words/],
    ['purpose of two sentences', (w) => (w.files[0].purpose = 'One. Two.'), /must be one sentence/],
    ['check without a line', (w) => (w.files[0].check = [{ text: 'Is it right?' }]), /needs a line number/],
    ['missing function words', (w) => (w.files.find((f) => f.path === ORDER).functions = {}), /functions.cancelOrder: "does" missing/],
    ['made-up function', (w) => (w.files[0].functions = { invented: { does: 'x.' } }), /not a changed function in this file/],
    ['missing file', (w) => w.files.pop(), /no words written for this file/],
    ['bug without a trigger', (w) => (w.files[0].bugs = [{ ...BUG, trigger: '' }]), /bugs\[0\]: needs "trigger"/],
    ['bug without a result', (w) => (w.files[0].bugs = [{ ...BUG, result: undefined }]), /bugs\[0\]: needs "result"/],
    ['bug without file and line', (w) => (w.files[0].bugs = [{ ...BUG, at: 'line 4' }]), /bugs\[0\]: needs "at" as file:line/],
    ['bug without a label', (w) => (w.files[0].bugs = [{ ...BUG, label: 'likely' }]), /bugs\[0\]: "label" must be "confirmed" or "suspected, not checked"/],
    ['bug in a code word', (w) => (w.files[0].bugs = [{ ...BUG, result: 'the cancelledAt date is lost' }]), /bugs\[0\]\.result: "cancelledAt" is a code word/],
  ];
  for (const [name, change, expected] of failing) {
    await t.test(`fails on ${name}`, () => {
      const w = words(facts);
      change(w);
      const problems = checkWords(facts, w, null);
      assert.ok(problems.some((p) => expected.test(p)), problems.join('\n'));
    });
  }

  await t.test('backticked real names and explained terms pass', () => {
    const w = words(facts);
    w.files.find((f) => f.path === ORDER).changed = 'Now `cancelOrder` asks for a refund through `audit.record`.';
    assert.deepEqual(checkWords(facts, w, null), []);
  });

  const dir = mkdtempSync(path.join(tmpdir(), 'review-dir-'));
  writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(facts));
  writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify(words(facts)));
  const orderNumber = facts.files.findIndex((f) => f.path === ORDER) + 1;

  await t.test('check command exits 0 on clean words', () => {
    assert.match(review(dir, 'check'), /plain-words check passed/);
  });

  await t.test('open shows the counts and the first card', () => {
    const out = review(dir, 'open');
    assert.match(out, /5 files\. 4 need a close look: 2, 3, 4, 5\./);
    assert.match(out, /WHERE WE ARE  task not named \| review-\w+ on feature\/cancel \| Review: file 1 of 5/);
    assert.match(out, /ATTENTION: SKIM/);
  });

  await t.test('next marks reviewed and moves on', () => {
    review(dir, 'next');
    const s = state(dir);
    assert.equal(s.current, 1);
    assert.equal(s.files[0].status, 'reviewed');
  });

  await t.test('go by name, card shows facts with marks', () => {
    const out = review(dir, 'go', 'cancel-order');
    assert.equal(state(dir).current, orderNumber - 1);
    assert.match(out, /NEW: writes orders: status, cancelledAt/);
    assert.match(out, /GONE: writes orders: status \(was line 4\)/);
    assert.match(out, /`audit.record\(\.\.\.\)`/);
    assert.match(out, /Test file changed with it/);
  });

  await t.test('go with two matches stays put', () => {
    const out = review(dir, 'go', 'src');
    assert.match(out, /files match "src"/);
    assert.equal(state(dir).current, orderNumber - 1);
  });

  await t.test('important jumps to the next unreviewed look-closely file', () => {
    review(dir, 'go', '2');
    review(dir, 'important');
    assert.equal(state(dir).current, 2);
  });

  await t.test('pack writes the per-file pack', () => {
    review(dir, 'ask', '--q', 'why?', '--a', 'because.');
    const pack = review(dir, 'pack').trim();
    const text = readFileSync(pack, 'utf8');
    assert.match(text, /# Card/);
    assert.match(text, /Q: why\?/);
  });

  await t.test('a finished change flags files reviewed earlier whose patch changed', () => {
    review(dir, 'go', String(orderNumber));
    review(dir, 'next');
    review(dir, 'go', 'README');
    const id = review(dir, 'change', 'say', 'more').trim();
    assert.equal(id, 'c1');
    assert.equal(state(dir).files.find((f) => f.path === 'README.md').status, 'changing');

    write(repo, 'README.md', '# Shop\n\n## Orders\n\nNewer text.\n');
    write(repo, ORDER, readFileSync(path.join(repo, ORDER), 'utf8').replace('amount: 10', 'amount: 12'));
    commit(repo, 'change c1');
    writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(collect({ repo, base: 'base', head: 'HEAD' })));
    review(dir, 'change-state', 'c1', 'done');
    const result = JSON.parse(review(dir, 'refresh'));
    assert.deepEqual(result.rewriteWords.sort(), ['README.md', ORDER].sort());
    assert.match(result.notice, /Change c1 is done; files \d and \d changed since you looked/);
    const s = state(dir);
    assert.equal(s.files.find((f) => f.path === ORDER).status, 'changed-look-again');
    assert.equal(s.files.find((f) => f.path === 'README.md').status, 'changed-look-again');
    assert.match(review(dir, 'list'), /^Change c1 is done/);
  });

  await t.test('summary lists change requests', () => {
    const out = review(dir, 'summary');
    assert.match(out, /c1 on README.md: say more -> done/);
    assert.match(out, /full checks must run once more/);
  });

  await t.test('every move leaves one diff pane open, close leaves none', () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'review-cmux-'));
    const log = path.join(bin, 'surfaces.json');
    writeFileSync(log, JSON.stringify({ next: 1, open: [], failDiffs: 0 }));
    writeFileSync(path.join(bin, 'cmux'), `#!/usr/bin/env node
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(${JSON.stringify(log)}, 'utf8'));
const [command, ...args] = process.argv.slice(2);
const save = () => fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(s));
if (command === 'diff' && s.failDiffs > 0) {
  s.failDiffs--;
  save();
  console.error('Error: Failed to write to socket (Broken pipe, errno 32)');
  process.exit(1);
}
if (command === 'diff' || command === 'markdown') {
  const ref = 'surface:' + s.next++;
  s.open.push({ ref, kind: command });
  save();
  console.log('OK surface=' + ref + ' pane=pane:1');
} else if (command === 'close-surface') {
  s.open = s.open.filter((surface) => surface.ref !== args[args.indexOf('--surface') + 1]);
  save();
}
`, { mode: 0o755 });
    const paneDir = mkdtempSync(path.join(tmpdir(), 'review-panes-'));
    writeFileSync(path.join(paneDir, 'facts.json'), JSON.stringify(facts));
    writeFileSync(path.join(paneDir, 'walkthrough.json'), JSON.stringify(words(facts)));
    const env = { ...ENV, TB_REVIEW_NO_PANES: '0', CMUX_WORKSPACE_ID: 'test', PATH: `${bin}:${process.env.PATH}` };
    const move = (...args) => execFileSync('node', [path.join(SCRIPTS, 'cards.mjs'), ...args, '--dir', paneDir, '--workspace', 'workspace:1'], { encoding: 'utf8', env });
    const diffs = () => JSON.parse(readFileSync(log, 'utf8')).open.filter((surface) => surface.kind === 'diff').map((surface) => surface.ref);

    for (const args of [['open'], ['next'], ['next'], ['back'], ['go', '4'], ['skip'], ['where']]) {
      move(...args);
      assert.deepEqual(diffs(), [state(paneDir).panes.diff], args.join(' '));
    }

    writeFileSync(log, JSON.stringify({ ...JSON.parse(readFileSync(log, 'utf8')), failDiffs: 5 }));
    const failed = move('back');
    assert.deepEqual(diffs(), []);
    assert.match(failed, /The change itself: .*\.diff/);

    move('close');
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')).open, []);
  });

  await t.test('a confirmed bug raises the file to look closely and marks its flowchart step', () => {
    const bugDir = mkdtempSync(path.join(tmpdir(), 'review-bugs-'));
    const first = facts.files[0].path;
    const w = words(facts);
    w.files[0].bugs = [{ ...BUG, at: `${first}:3` }];
    w.files[1].bugs = [{ ...BUG, label: 'suspected, not checked' }];
    const flow = { type: 'flowchart', nodes: [{ id: 'a', label: 'Start', symbols: [] }] };
    assert.ok(checkWords(facts, w, flow).some((p) => /a confirmed bug, but no step in the flowchart names this file/.test(p)));

    flow.nodes[0].symbols = [first];
    assert.deepEqual(checkWords(facts, w, flow), []);
    writeFileSync(path.join(bugDir, 'facts.json'), JSON.stringify(facts));
    writeFileSync(path.join(bugDir, 'walkthrough.json'), JSON.stringify(w));
    writeFileSync(path.join(bugDir, 'flow.json'), JSON.stringify(flow));

    const out = review(bugDir, 'open');
    assert.match(out, /5 files\. 5 need a close look: 1, 2, 3, 4, 5\./);
    assert.match(out, /ATTENTION: LOOK CLOSELY/);
    assert.match(out, /a possible bug below is confirmed/);
    assert.match(out, new RegExp(`CONFIRMED: when the user taps cancel twice, the money is given back twice   \`${first}:3\``));
    assert.match(readFileSync(path.join(bugDir, 'flow.html'), 'utf8'), /\[bug\]/);

    const second = review(bugDir, 'next');
    assert.match(second, /SUSPECTED, NOT CHECKED: when/);
    assert.doesNotMatch(second, /a possible bug below is confirmed/);
    assert.match(review(bugDir, 'list'), /1\. LOOK CLOSELY/);
  });

  await t.test('the linter line opens the review and its leftovers show on the file card', () => {
    const lintDir = mkdtempSync(path.join(tmpdir(), 'review-lint-'));
    const first = facts.files[0].path;
    writeFileSync(path.join(lintDir, 'facts.json'), JSON.stringify(facts));
    writeFileSync(path.join(lintDir, 'walkthrough.json'), JSON.stringify(words(facts)));
    writeFileSync(path.join(lintDir, 'lint.json'), JSON.stringify({
      line: 'Linter (standard ESLint rules): fixed 3 things in 2 files; 1 left.',
      notes: ['Python: ruff is not installed; skipped.'],
      fixedFiles: [first],
      problems: [{ path: first, line: 4, rule: 'no-unused-vars', message: "'x' is never used.", severity: 'error' }],
    }));

    const out = review(lintDir, 'open');
    assert.match(out, /Linter \(standard ESLint rules\): fixed 3 things in 2 files; 1 left\.\nPython: ruff is not installed; skipped\./);
    assert.match(out, /the linter fixed this file before the review/);
    assert.match(out, new RegExp(`- problem: 'x' is never used\\. \\(no-unused-vars\\)   \`${first}:4\``));
    assert.match(readFileSync(path.join(lintDir, 'review.md'), 'utf8'), /\*\*Linter\*\*/);
    assert.match(review(lintDir, 'next'), /\*\*Linter\*\*\n\nNothing left to fix in this file\./);
  });

  await t.test('no bugs adds no bug lines', () => {
    assert.doesNotMatch(review(dir, 'where'), /Possible bugs|CONFIRMED|SUSPECTED/);
  });

  await t.test('check command exits 1 with the problem', () => {
    const w = words(facts);
    w.tldr = 'The orchestrator did it.';
    writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify(w));
    const run = spawnSync('node', [path.join(SCRIPTS, 'cards.mjs'), 'check', '--dir', dir], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /tldr: uses "orchestrator"/);
  });
});
