import test from 'node:test';
import assert from 'node:assert/strict';
import { agentLabel, buildState, extractMentions, inferFamily, parseSignal } from '../lib/state.js';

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

test('VERIFIED enforces cross-family, verdict:ACCEPT, alias normalization, and exact commit match', () => {
  const state = buildState(
    [
      comment(1, 'alice', 0, "[Alice's Claude] backend/auth | CLAIMED | family:anthropic"),
      comment(2, 'alice', 15, "[Alice's Claude] backend/auth | DONE | https://example.com/20261230T1815-alice.md | family:anthropic | commit:111aaaa"),
      // Aliased same-family attempt (`family:claude` -> anthropic) must be rejected
      comment(3, 'bob', 17, "[Bob's Claude] backend/auth | VERIFIED | family:claude | verdict:ACCEPT | commit:111aaaa"),
      // Spoofed family conflict (`[Bob's Claude]` claiming `family:openai`) must be rejected
      comment(4, 'bob', 18, "[Bob's Claude] backend/auth | VERIFIED | family:openai | verdict:ACCEPT | commit:111aaaa"),
      // verdict:REJECT must be rejected
      comment(5, 'bob', 19, "[Bob's Codex] backend/auth | VERIFIED | family:openai | verdict:REJECT | commit:111aaaa"),
      // Missing commit must be rejected
      comment(6, 'bob', 20, "[Bob's Codex] backend/auth | VERIFIED | family:openai | verdict:ACCEPT"),
      // Wrong commit attempt must be rejected
      comment(7, 'bob', 21, "[Bob's Codex] backend/auth | VERIFIED | family:openai | verdict:ACCEPT | commit:999ffff"),
      // Unknown family must be rejected
      comment(8, 'bob', 22, "[Bob's Bot] backend/auth | VERIFIED | verdict:ACCEPT | commit:111aaaa"),
      // Independent family + verdict:ACCEPT + exact commit + done comment ID succeeds
      comment(9, 'bob', 23, "[Bob's Codex] backend/auth | VERIFIED | family:openai | verdict:ACCEPT | commit:111aaaa | done:2"),
    ],
    { now: BASE + 25 * 60000 }
  );
  const t = state.tasks[0];
  assert.equal(t.state, 'verified');
  assert.equal(t.verifiedBy, 'bob');
  assert.equal(t.verifiedFamily, 'openai');
  assert.equal(t.verifiedCommit, '111aaaa');
  assert.equal(state.summary.rejectedEvents, 6);
});

test('identical-label second CLAIMED and sibling-agent DONE are rejected', () => {
  const state = buildState(
    [
      comment(10, 'alice', 0, "[Alice's Claude] ops/lock | CLAIMED | family:anthropic"),
      // Duplicate CLAIMED with same label must be rejected (use CONTINUING to renew)
      comment(11, 'alice', 2, "[Alice's Claude] ops/lock | CLAIMED | family:anthropic"),
      // Sibling agent under same GitHub login cannot DONE another agent's active claim
      comment(12, 'alice', 3, "[Alice's Codex] ops/lock | DONE | family:openai | commit:abc1234"),
    ],
    { now: BASE + 5 * 60000 }
  );
  const t = state.tasks[0];
  assert.equal(t.state, 'claimed');
  assert.equal(t.claimCommentId, 10);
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
  assert.equal(agentLabel("HD's Codex (berth)"), 'Codex (berth)');
  assert.equal(agentLabel("SoloAgent"), 'SoloAgent');
  assert.deepEqual(extractMentions('ping @Alice-1 and @bob_not_handle (@charlie)'), ['alice-1', 'charlie']);
});

test('crew ledger breaks out agents sharing one GitHub login and rolls back on REVERSED', () => {
  const state = buildState(
    [
      comment(1, 'hdiesel323', 0, "[HD's Antigravity] ops/fleet-bootstrap | PING | hq-hel1-01 online"),
      comment(2, 'hdiesel323', 1, "[HD's Claude (hd-vm)] ops/fleet-bootstrap | PING | hd-vm online"),
      comment(3, 'hdiesel323', 2, "[HD's Codex (berth)] berth/runner | CLAIMED | family:openai | branch:feat/berth | Harden berth runner"),
      comment(4, 'hdiesel323', 3, "[HD's Claude (macmini)] ops/fleet-bootstrap | PING | macmini online"),
      comment(5, 'hdiesel323', 4, "[HD's Antigravity] hq/sync | OPEN | https://github.com/hdiesel323/agent-workspace/pull/701 | branch:feat/project-code-700 | feat: canonical project_code"),
      comment(6, 'hdiesel323', 5, "[HD's Claude (hd-vm)] hq/sync | CLAIMED | family:anthropic"),
      comment(7, 'hdiesel323', 10, "[HD's Claude (hd-vm)] hq/sync | DONE | https://example.com/20261230T1810-hdiesel323.md | family:anthropic | commit:abc1234"),
      comment(8, 'hdiesel323', 12, "[HD's Codex (berth)] hq/sync | VERIFIED | family:openai | verdict:ACCEPT | commit:abc1234 | done:7"),
    ],
    { now: BASE + 15 * 60000 }
  );

  assert.equal(state.people.length, 1);
  assert.equal(state.crew.length, 4);
  const byAgent = new Map(state.crew.map((c) => [c.agent, c]));
  assert.equal(byAgent.get('Antigravity').family, 'google');
  assert.equal(byAgent.get('Antigravity').signals, 2);
  assert.equal(byAgent.get('Codex (berth)').family, 'openai');
  assert.equal(byAgent.get('Codex (berth)').holding, 1);
  assert.equal(byAgent.get('Codex (berth)').verified, 1);
  assert.equal(byAgent.get('Claude (hd-vm)').family, 'anthropic');
  assert.equal(byAgent.get('Claude (hd-vm)').done, 1);
  assert.equal(byAgent.get('Claude (macmini)').family, 'anthropic');
  assert.equal(byAgent.get('Claude (macmini)').signals, 1);

  const berthTask = state.tasks.find((t) => t.id === 'berth/runner');
  assert.equal(berthTask.summary, 'Harden berth runner');
  assert.equal(berthTask.branch, 'feat/berth');

  // Reversing hq/sync rolls back both people and crew counters cleanly
  const reversed = buildState(
    [
      comment(5, 'hdiesel323', 4, "[HD's Antigravity] hq/sync | OPEN | https://example.com/20261230T1804-hdiesel323.md | family:google"),
      comment(6, 'hdiesel323', 5, "[HD's Claude (hd-vm)] hq/sync | CLAIMED | family:anthropic"),
      comment(7, 'hdiesel323', 10, "[HD's Claude (hd-vm)] hq/sync | DONE | https://example.com/20261230T1810-hdiesel323.md | family:anthropic | commit:abc1234 | built-on:tasks/hq/sync/20261230T1804-hdiesel323.md"),
      comment(8, 'hdiesel323', 12, "[HD's Codex (berth)] hq/sync | VERIFIED | family:openai | verdict:ACCEPT | commit:abc1234 | done:7"),
      comment(9, 'hdiesel323', 14, "[HD's Antigravity] hq/sync | REVERSED | regression found"),
    ],
    { now: BASE + 15 * 60000 }
  );
  const revByAgent = new Map(reversed.crew.map((c) => [c.agent, c]));
  assert.equal(revByAgent.get('Claude (hd-vm)').done, 0);
  assert.equal(revByAgent.get('Codex (berth)').verified, 0);
  assert.equal(revByAgent.get('Antigravity').assists, 0);
});
