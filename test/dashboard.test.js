import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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
    assert.ok(Array.isArray(api.state.crew));
    assert.equal(api.state.crew.some((c) => c.as === "Maya's Claude"), true);
    assert.equal(api.state.crew.some((c) => c.as === "Maya's Claude #2"), true);
    // Stranger comment (#1014) must be ignored by trusted-author filter
    assert.equal(api.state.events.some((e) => e.login === 'random-stranger'), false);

    // Path traversal blocked & malformed `GET //` returns 400 without crashing server
    const trav = await fetch(`${base}/../package.json`);
    assert.ok(trav.status === 403 || trav.status === 404);

    const badSlash = await fetch(`${base}//`);
    assert.equal(badSlash.status, 400);
    assert.equal(badSlash.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(badSlash.headers.get('content-security-policy'));

    // Server remains healthy after malformed request
    const healthAfter = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(healthAfter.ok, true);

    // Execute client app.js against /api/state to verify DOM rendering without errors
    const appJs = await fetch(`${base}/app.js`).then((r) => r.text());
    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'dashboard/public/index.html'), 'utf8');
    const ids = [...indexHtml.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    const els = new Map(ids.map((id) => [id, { id, textContent: '', innerHTML: '', className: '', hidden: false, addEventListener() {} }]));
    const soloPayload = structuredClone(api);
    soloPayload.state.crew.push({
      key: 'bot::soloagent',
      login: 'bot',
      human: 'SoloAgent',
      agent: 'SoloAgent',
      as: 'SoloAgent',
      family: 'unknown',
      done: 0,
      verified: 0,
      assists: 0,
      findings: 0,
      holding: 0,
      signals: 1,
    });
    const ctx = {
      document: {
        getElementById(id) {
          if (!els.has(id)) throw new Error(`Missing element #${id}`);
          return els.get(id);
        },
        querySelectorAll() {
          return [];
        },
      },
      fetch: async () => ({ json: async () => soloPayload }),
      setInterval: () => {},
      URL,
      Date,
      console,
    };
    vm.runInNewContext(appJs, ctx);
    await new Promise((r) => setTimeout(r, 30));
    assert.match(els.get('crew-table').innerHTML, /Claude #2/);
    assert.match(els.get('crew-table').innerHTML, /pill-family/);
    assert.doesNotMatch(els.get('crew-table').innerHTML, /SoloAgent · @bot/);
    assert.match(els.get('crew-table').innerHTML, /@bot · 1 sig/);
    assert.match(els.get('task-table').innerHTML, /Maya&#39;s Claude #2 \(anthropic\)/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
