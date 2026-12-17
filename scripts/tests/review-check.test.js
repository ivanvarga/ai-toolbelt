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

  await t.test('check command exits 1 with the problem', () => {
    const w = words(facts);
    w.tldr = 'The orchestrator did it.';
    writeFileSync(path.join(dir, 'walkthrough.json'), JSON.stringify(w));
    const run = spawnSync('node', [path.join(SCRIPTS, 'cards.mjs'), 'check', '--dir', dir], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stdout, /tldr: uses "orchestrator"/);
  });
});
