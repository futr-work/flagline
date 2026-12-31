import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const FLAGLINE = path.join(REPO_ROOT, 'bin', 'flagline.mjs');
const INTEL = path.join(REPO_ROOT, 'bin', 'flagline-intel.mjs');

function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flagline-cli-test-'));
  const fakeGh = path.join(dir, 'fake-gh.mjs');
  const dbPath = path.join(dir, 'comments.json');
  fs.writeFileSync(dbPath, '[]\n');

  // Minimal fake `gh` CLI persisting comments to JSON
  fs.writeFileSync(
    fakeGh,
    `#!/usr/bin/env node
import fs from 'node:fs';
const db = process.env.FAKE_GH_DB;
const args = process.argv.slice(2);
if (args[0] === 'api' && args[1] === 'user') {
  console.log(process.env.FAKE_GH_USER || 'tester');
  process.exit(0);
}
if (args[0] === 'api') {
  const bodyArgIdx = args.indexOf('-f');
  const comments = JSON.parse(fs.readFileSync(db, 'utf8'));
  if (bodyArgIdx >= 0) {
    const body = args[bodyArgIdx + 1].replace(/^body=/, '');
    const nextId = comments.length ? comments.at(-1).id + 1 : 100;
    const rec = {
      id: nextId,
      user: { login: process.env.FAKE_GH_USER || 'tester' },
      author_association: 'OWNER',
      created_at: new Date().toISOString(),
      body,
      html_url: 'https://github.com/futr-work/test/issues/1#issuecomment-' + nextId,
    };
    comments.push(rec);
    fs.writeFileSync(db, JSON.stringify(comments, null, 2));
    console.log(JSON.stringify(rec));
    process.exit(0);
  }
  console.log(JSON.stringify(comments));
  process.exit(0);
}
process.exit(1);
`,
    { mode: 0o755 }
  );

  // Copy config & templates into sandbox git repo
  const work = path.join(dir, 'repo');
  fs.mkdirSync(path.join(work, 'templates'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'flagline.config.json'), path.join(work, 'flagline.config.json'));
  fs.copyFileSync(path.join(REPO_ROOT, 'templates', 'notes.md'), path.join(work, 'templates', 'notes.md'));
  const cfg = JSON.parse(fs.readFileSync(path.join(work, 'flagline.config.json'), 'utf8'));
  cfg.project.repo = 'futr-work/test-board';
  fs.writeFileSync(path.join(work, 'flagline.config.json'), JSON.stringify(cfg, null, 2));

  execFileSync('git', ['init', '-q'], { cwd: work });
  execFileSync('git', ['config', 'user.email', 'test@futr.work'], { cwd: work });
  execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: work });
  execFileSync('git', ['add', '.'], { cwd: work });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: work });

  const run = (bin, args, extraEnv = {}) =>
    execFileSync(process.execPath, [bin, ...args], {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...process.env,
        FLAGLINE_ROOT: work,
        FLAGLINE_GH_BIN: fakeGh,
        FLAGLINE_NO_PUSH: '1',
        FAKE_GH_DB: dbPath,
        FAKE_GH_USER: 'alice',
        ...extraEnv,
      },
    });

  return { dir, work, dbPath, run };
}

test('full lifecycle: init -> claim -> intel -> done -> cross-family verify -> ping -> unread', () => {
  const sb = makeSandbox();
  try {
    const initOut = sb.run(FLAGLINE, ['init', '--as', 'Alice', '--agent', 'Claude']);
    assert.match(initOut, /Alice's Claude/);

    const claimOut = sb.run(FLAGLINE, ['claim', 'backend/queue']);
    assert.match(claimOut, /Claimed backend\/queue/);

    // Duplicate claim by sibling worker must fail
    assert.throws(() => sb.run(FLAGLINE, ['claim', 'backend/queue', '--worker', '2']), /held by/);

    // Done with TODO placeholder still in notes must fail
    assert.throws(() => sb.run(FLAGLINE, ['done', 'backend/queue']), /still contains "TODO"/);

    // Secret in ping must be refused
    const fakeSecret = 'ghp_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2';
    assert.throws(() => sb.run(FLAGLINE, ['ping', 'backend/queue', `oops ${fakeSecret}`]), /secret-shaped content/);

    // Fill notes cleanly and mark DONE
    const notesPath = sb.run(FLAGLINE, ['notes', 'backend/queue']).trim();
    fs.writeFileSync(
      path.join(sb.work, notesPath),
      '# backend/queue\n\n## What I tried\nFixed queue retry.\n\n## Next steps\nnone\n\n## Where\nmain\n'
    );
    const intelOut = sb.run(INTEL, [
      'add',
      'finding',
      'retry-cap',
      '--task',
      'backend/queue',
      '--status',
      'verified',
      '--summary',
      'Cap retries at 5 to avoid loop',
    ]);
    assert.match(intelOut, /Published finding:retry-cap/);

    const mapOut = sb.run(INTEL, ['map']);
    assert.match(mapOut, /flowchart LR/);
    assert.match(mapOut, /finding:retry-cap/);

    const doneOut = sb.run(FLAGLINE, ['done', 'backend/queue', '--commit', 'abc1234']);
    assert.match(doneOut, /Hoisted DONE/);

    // Verify without explicit --commit must fail
    assert.throws(
      () => sb.run(FLAGLINE, ['verify', 'backend/queue', '--as', "Bob's Codex", '--family', 'openai'], { FAKE_GH_USER: 'bob' }),
      /--commit <sha> is required/
    );

    // Same-family verify must fail
    assert.throws(
      () => sb.run(FLAGLINE, ['verify', 'backend/queue', '--as', "Bob's Claude", '--family', 'anthropic', '--commit', 'abc1234'], { FAKE_GH_USER: 'bob' }),
      /cross-family verification required/
    );

    // Cross-family verify succeeds
    const verOut = sb.run(
      FLAGLINE,
      ['verify', 'backend/queue', '--as', "Bob's Codex", '--family', 'openai', '--commit', 'abc1234'],
      { FAKE_GH_USER: 'bob' }
    );
    assert.match(verOut, /Hoisted VERIFIED/);

    // Ping from sibling agent on SAME GitHub login (`alice` running Codex) surfaces in Alice's Claude `unread`
    sb.run(FLAGLINE, ['ping', 'backend/queue', '@alice sibling agent verified and ready'], {
      FAKE_GH_USER: 'alice',
      FLAGLINE_AS: "Alice's Codex",
    });
    const unreadOut = sb.run(FLAGLINE, ['unread'], { FAKE_GH_USER: 'alice' });
    assert.match(unreadOut, /\[MENTION\]/);
    assert.match(unreadOut, /sibling agent verified/);
    assert.match(unreadOut, /UNTRUSTED COORDINATION DATA/);

    const statusJson = JSON.parse(sb.run(FLAGLINE, ['status', '--json']));
    assert.equal(statusJson.summary.verified, 1);
    assert.equal(statusJson.summary.findings, 1);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});

test('init without --agent auto-detects active harness per command with --host tag', () => {
  const sb = makeSandbox();
  try {
    const clearedEnv = {
      FLAGLINE_AGENT: '',
      FLAGLINE_AS: '',
      ANTIGRAVITY_SESSION_ID: '',
      AGY_SESSION_ID: '',
      GEMINI_CLI: '',
      CLAUDECODE: '',
      CLAUDE_CODE_ENTRYPOINT: '',
      CLAUDE_PROJECT_DIR: '',
      CODEX_THREAD_ID: '',
      CODEX_CI: '',
      CODEX_SANDBOX: '',
      OPENCODE: '',
    };

    const initOut = sb.run(FLAGLINE, ['init', '--as', 'Alice', '--host', 'berth'], {
      ...clearedEnv,
      ANTIGRAVITY_SESSION_ID: 's1',
    });
    assert.match(initOut, /\[Alice's Antigravity \(berth\)\]/);
    assert.match(initOut, /auto-detecting harness/);

    const claudeOut = sb.run(FLAGLINE, ['whoami'], { ...clearedEnv, CLAUDECODE: '1' });
    assert.match(claudeOut, /as:\s+\[Alice's Claude \(berth\)\]/);
    assert.match(claudeOut, /family:\s+anthropic/);

    const codexOut = sb.run(FLAGLINE, ['whoami'], { ...clearedEnv, CODEX_THREAD_ID: 't1' });
    assert.match(codexOut, /as:\s+\[Alice's Codex \(berth\)\]/);
    assert.match(codexOut, /family:\s+openai/);

    const agyOut = sb.run(FLAGLINE, ['whoami'], { ...clearedEnv, ANTIGRAVITY_SESSION_ID: 's1' });
    assert.match(agyOut, /as:\s+\[Alice's Antigravity \(berth\)\]/);
    assert.match(agyOut, /family:\s+google/);
  } finally {
    fs.rmSync(sb.dir, { recursive: true, force: true });
  }
});
