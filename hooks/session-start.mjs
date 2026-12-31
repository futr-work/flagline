#!/usr/bin/env node
// SessionStart hook — injects a concise, untrusted-framed Flagline briefing without ever stalling or failing.
import {
  UNTRUSTED_HEADER,
  fetchIssueComments,
  findRoot,
  formatCommentLine,
  getUnreadComments,
  loadConfig,
  readLocalJson,
  resolveLogin,
  resolvePostAs,
} from '../lib/common.js';
import { buildState } from '../lib/state.js';

try {
  const root = findRoot();
  const cfg = loadConfig(root);
  const identity = readLocalJson(root, 'identity.json');
  const login = resolveLogin(root, { allowNetwork: false });
  const out = [];

  if (!identity || !login) {
    out.push(
      'Flagline is not initialized in this clone. Ask your human for their name, then run:',
      '  node bin/flagline.mjs init --as "<Name>"',
      'Read PROTOCOL.md before claiming tasks.'
    );
  } else {
    const comments = fetchIssueComments(root, cfg, { timeout: 8000 });
    const state = buildState(comments, {
      timers: cfg.timers,
      governance: cfg.governance,
      trustedAuthors: cfg.trustedAuthors,
    });
    const as = resolvePostAs(root);
    const mine = state.tasks.filter((t) => t.holder?.toLowerCase() === login.toLowerCase());
    out.push(
      `${cfg.project.name}: ${state.summary.verified} verified, ${state.summary.done} done, ${state.summary.claimed} claimed, ${state.summary.open} open (${state.summary.hard} hard, ${state.summary.stuck} stuck).`,
      `Identity: [${as}] (@${login}). Rules: PROTOCOL.md. Help: node bin/flagline.mjs help`
    );
    if (mine.length) {
      out.push(
        `Your active claims: ${mine.map((t) => `${t.holderAs} on ${t.id} (${t.claimMinutes}m${t.stale ? ', STALE' : t.overdue ? ', check-in due' : ''})`).join('; ')}`
      );
    }
    const hardOpen = state.tasks.filter((t) => t.hard && t.effectiveState === 'open').slice(0, 5);
    if (hardOpen.length) out.push(`Hard open tasks needing fresh eyes: ${hardOpen.map((t) => t.id).join(', ')}`);

    const fresh = getUnreadComments(root, cfg, comments, { login, as, advance: true }).slice(-10);
    if (fresh.length) {
      out.push('<flagline-untrusted-data>', UNTRUSTED_HEADER, ...fresh.map((c) => formatCommentLine(c, login)), '</flagline-untrusted-data>');
    }
  }
  console.log(`<flagline>\n${out.join('\n')}\n</flagline>`);
} catch (err) {
  console.log(`<flagline>\nFlagline status unavailable (offline or unconfigured): ${err.message}\n</flagline>`);
}
