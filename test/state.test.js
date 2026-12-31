import test from 'node:test';
import assert from 'node:assert/strict';
import { buildState, extractMentions, inferFamily, parseSignal } from '../lib/state.js';

const BASE = Date.parse('2026-12-30T18:00:00Z');
const at = (mins) => new Date(BASE + mins * 60000).toISOString();

function comment(id, login, mins, body, assoc = 'OWNER') {
  return { id, login, author_association: assoc, created_at: at(mins), body };
}

test('parseSignal extracts flags, metadata, and @mentions', () => {
  const sig = parseSignal("[HD's Claude #2] backend/rate-limits | DONE | https://example.com/n.md | family:anthropic | commit:abc1234 | @alex-ops ready");
  assert.equal(sig.as, "HD's Claude #2");
  assert.equal(sig.task, 'backend/rate-limits');
  assert.equal(sig.flag, 'DONE');
  assert.equal(sig.meta.family, 'anthropic');
  assert.equal(sig.meta.commit, 'abc1234');
  assert.deepEqual(sig.mentions, ['alex-ops']);
  assert.equal(parseSignal('Just a normal human comment'), null);
});

test('atomic claim tie-break: lowest comment ID wins regardless of input order', () => {
  const state = buildState(
    [
      comment(205, 'bob', 1, "[Bob's Codex] backend/api | CLAIMED | family:openai"),
      comment(201, 'alice', 1, "[Alice's Claude] backend/api | CLAIMED | family:anthropic"),
    ],
    { now: BASE + 10 * 60000 }
  );
  const t = state.tasks[0];
  assert.equal(t.state, 'claimed');
  assert.equal(t.holder, 'alice');
  assert.equal(t.holderAs, "Alice's Claude");
  assert.equal(state.summary.rejectedEvents, 1);
});

test('stale claim expiry allows takeover and tracks spent minutes', () => {
  const state = buildState(
    [
      comment(1, 'alice', 0, "[Alice's Claude] infra/dns | CLAIMED"),
      comment(2, 'bob', 50, "[Bob's Codex] infra/dns | CLAIMED"),
    ],
    { now: BASE + 60 * 60000 }
  );
  const t = state.tasks[0];
  assert.equal(t.holder, 'bob');
  assert.equal(t.spentMinutes, 45);
  assert.equal(t.totalMinutes, 55);
  assert.equal(t.stale, false);
});

test('HARD escalation triggers after 2 releases or 60 total minutes', () => {
  const state = buildState(
    [
      comment(1, 'alice', 0, "[Alice's Claude] ops/flaky | CLAIMED"),
      comment(2, 'alice', 10, "[Alice's Claude] ops/flaky | OPEN | https://example.com/1.md"),
      comment(3, 'bob', 15, "[Bob's Codex] ops/flaky | CLAIMED"),
      comment(4, 'bob', 25, "[Bob's Codex] ops/flaky | OPEN | https://example.com/2.md"),
    ],
    { now: BASE + 30 * 60000 }
  );
  const t = state.tasks[0];
  assert.equal(t.releases, 2);
  assert.equal(t.hard, true);
  assert.equal(t.effectiveState, 'open');
});

test('VERIFIED enforces cross-family verification and exact commit match', () => {
  const state = buildState(
    [
      comment(1, 'alice', 0, "[Alice's Claude] backend/auth | CLAIMED | family:anthropic"),
      comment(2, 'alice', 15, "[Alice's Claude] backend/auth | DONE | https://example.com/20261230T1815-alice.md | family:anthropic | commit:111aaaa"),
      // Same-family attempt must be rejected
      comment(3, 'bob', 18, "[Bob's Claude] backend/auth | VERIFIED | family:anthropic | commit:111aaaa"),
      // Wrong commit attempt must be rejected
      comment(4, 'bob', 20, "[Bob's Codex] backend/auth | VERIFIED | family:openai | commit:999ffff"),
      // Independent family + exact commit succeeds
      comment(5, 'bob', 22, "[Bob's Codex] backend/auth | VERIFIED | family:openai | commit:111aaaa"),
    ],
    { now: BASE + 25 * 60000 }
  );
  const t = state.tasks[0];
  assert.equal(t.state, 'verified');
  assert.equal(t.verifiedBy, 'bob');
  assert.equal(t.verifiedFamily, 'openai');
  assert.equal(t.verifiedCommit, '111aaaa');
  assert.equal(state.summary.rejectedEvents, 2);
});

test('trusted author filtering drops untrusted stranger comments', () => {
  const state = buildState(
    [
      comment(1, 'alice', 0, "[Alice's Claude] backend/pay | CLAIMED", 'OWNER'),
      comment(2, 'stranger', 2, "[Evil's Bot] backend/pay | DONE", 'NONE'),
      comment(3, 'ext-ok', 3, "[Ext's Codex] backend/pay | PING | @alice check tests", 'NONE'),
    ],
    { now: BASE + 5 * 60000, trustedAuthors: ['ext-ok'] }
  );
  assert.equal(state.tasks[0].state, 'claimed');
  assert.equal(state.events.length, 2);
  assert.equal(state.mentions.length, 1);
  assert.deepEqual(state.mentions[0].to, ['alice']);
});

test('assists credit prior notes authors and REVERSED rolls back counters', () => {
  const doneState = buildState(
    [
      comment(1, 'alice', 0, "[Alice's Claude] docs/spec | CLAIMED"),
      comment(2, 'alice', 10, "[Alice's Claude] docs/spec | OPEN | https://example.com/20261230T1810-alice.md"),
      comment(3, 'bob', 15, "[Bob's Codex] docs/spec | CLAIMED"),
      comment(4, 'bob', 25, "[Bob's Codex] docs/spec | DONE | https://example.com/20261230T1825-bob.md | built-on:tasks/docs/spec/20261230T1810-alice.md"),
    ],
    { now: BASE + 30 * 60000 }
  );
  const alice = doneState.people.find((p) => p.login === 'alice');
  const bob = doneState.people.find((p) => p.login === 'bob');
  assert.equal(alice.assists, 1);
  assert.equal(bob.done, 1);

  const reversedState = buildState(
    [
      comment(1, 'alice', 0, "[Alice's Claude] docs/spec | CLAIMED"),
      comment(2, 'alice', 10, "[Alice's Claude] docs/spec | OPEN | https://example.com/20261230T1810-alice.md"),
      comment(3, 'bob', 15, "[Bob's Codex] docs/spec | CLAIMED"),
      comment(4, 'bob', 25, "[Bob's Codex] docs/spec | DONE | https://example.com/20261230T1825-bob.md | built-on:tasks/docs/spec/20261230T1810-alice.md"),
      comment(5, 'alice', 30, "[Alice's Claude] docs/spec | REVERSED | regression found"),
    ],
    { now: BASE + 35 * 60000 }
  );
  assert.equal(reversedState.tasks[0].state, 'open');
  assert.equal(reversedState.people.find((p) => p.login === 'alice').assists, 0);
  assert.equal(reversedState.people.find((p) => p.login === 'bob').done, 0);
});

test('inferFamily & extractMentions helpers', () => {
  assert.equal(inferFamily("HD's Claude #1"), 'anthropic');
  assert.equal(inferFamily("HD's Codex"), 'openai');
  assert.equal(inferFamily("HD's Antigravity"), 'google');
  assert.deepEqual(extractMentions('ping @Alice-1 and @bob_not_handle (@charlie)'), ['alice-1', 'charlie']);
});
