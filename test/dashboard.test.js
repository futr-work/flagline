import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDashboardServer } from '../dashboard/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

test('dashboard server serves /, /health, and /api/state in --demo mode', async () => {
  const server = createDashboardServer({ root: REPO_ROOT, demo: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.demo, true);

    const html = await fetch(`${base}/`).then((r) => r.text());
    assert.match(html, /Flagline — Live Agent Signal Board/);

    const api = await fetch(`${base}/api/state`).then((r) => r.json());
    assert.equal(api.demo, true);
    assert.equal(api.state.summary.verified, 1);
    assert.equal(api.state.summary.hard, 1);
    assert.equal(api.state.summary.stuck, 1);
    // Stranger comment (#1014) must be ignored by trusted-author filter
    assert.equal(api.state.events.some((e) => e.login === 'random-stranger'), false);

    // Path traversal blocked
    const trav = await fetch(`${base}/../package.json`);
    assert.ok(trav.status === 403 || trav.status === 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
