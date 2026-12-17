const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const BASE_ORDER = `import { db } from "../db";

export function markCancelled(id: string) {
  return db.collection("orders").updateOne({ _id: id }, { $set: { status: "cancelled" } });
}

export function cancelOrder(id: string) {
  return markCancelled(id);
}
`;

const HEAD_ORDER = `import { db } from "../db";

export function canCancel(order: { shipped: boolean }) {
  return !order.shipped;
}

export async function cancelOrder(id: string, reason: string) {
  await db.collection("orders").updateOne({ _id: id }, { $set: { status: "cancelled", cancelledAt: new Date() } });
  const res = await fetch(\`\${process.env.PAYMENTS_URL}/v1/refunds\`, { method: "POST", body: JSON.stringify({ orderId: id, amount: 10 }) });
  audit.record(id, reason);
  return res;
}
`;

const API = `import { cancelOrder, markCancelled } from "../orders/cancel-order";
import { helper } from "../old-helper";

export function route(id: string) {
  return cancelOrder(id, "user") ?? markCancelled(id) ?? helper();
}
`;

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function write(dir, file, text) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
}

function commit(dir, message) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', message]);
}

function makeRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'review-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 't@t']);
  git(dir, ['config', 'user.name', 't']);
  write(dir, 'src/orders/cancel-order.ts', BASE_ORDER);
  write(dir, 'src/api/orders.ts', API);
  write(dir, 'src/old-helper.ts', 'export function helper() {\n  return 1;\n}\n');
  write(dir, 'package.json', '{\n  "dependencies": {\n    "left-pad": "^1.0.0"\n  }\n}\n');
  write(dir, 'README.md', '# Shop\n\n## Orders\n\nOld text.\n');
  write(dir, '.gitignore', 'node_modules\n');
  commit(dir, 'base');
  git(dir, ['branch', 'base']);
  git(dir, ['switch', '-qc', 'feature/cancel']);
  write(dir, 'src/orders/cancel-order.ts', HEAD_ORDER);
  write(dir, 'src/orders/cancel-order.test.ts', 'test("x", () => {});\n');
  rmSync(path.join(dir, 'src/old-helper.ts'));
  write(dir, 'package.json', '{\n  "dependencies": {\n    "left-pad": "^1.0.0",\n    "stripe": "^1.0.0"\n  }\n}\n');
  write(dir, 'migrations/001-refunds.sql', 'CREATE TABLE refunds (id int);\n');
  write(dir, 'README.md', '# Shop\n\n## Orders\n\nNew text.\n');
  commit(dir, 'feature');
  return dir;
}

function globalTypescript() {
  try {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    const ts = path.join(root, 'typescript');
    return existsSync(path.join(ts, 'package.json')) ? ts : null;
  } catch {
    return null;
  }
}

function linkTypescript(dir, ts) {
  mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  symlinkSync(ts, path.join(dir, 'node_modules', 'typescript'));
}

module.exports = { makeRepo, globalTypescript, linkTypescript, git, write, commit };
