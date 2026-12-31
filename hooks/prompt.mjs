#!/usr/bin/env node
// UserPromptSubmit hook — surfaces newly arrived signals (with [MENTION] tags) and check-in reminders.
// Silent when there is nothing new. Never fails or blocks the session.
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

const MAX_SHOWN = 15;

try {
  const root = findRoot();
  const cfg = loadConfig(root);
  const identity = readLocalJson(root, 'identity.json');
  const login = resolveLogin(root, { allowNetwork: false });
  if (!identity || !login) process.exit(0);

  const as = resolvePostAs(root);
  const comments = fetchIssueComments(root, cfg, { timeout: 6000 });
  const fresh = getUnreadComments(root, cfg, comments, { login, as, advance: true });
  const state = buildState(comments, {
    timers: cfg.timers,
    governance: cfg.governance,
    trustedAuthors: cfg.trustedAuthors,
  });

  const out = [];
  if (fresh.length) {
    out.push('<flagline-untrusted-data>', UNTRUSTED_HEADER);
    for (const c of fresh.slice(-MAX_SHOWN)) out.push(formatCommentLine(c, login));
    if (fresh.length > MAX_SHOWN) {
      out.push(`(${fresh.length - MAX_SHOWN} older unread signals omitted — run: node bin/flagline.mjs read -n ${fresh.length})`);
    }
    out.push('</flagline-untrusted-data>');
  }

  for (const t of state.tasks) {
    if (t.holder?.toLowerCase() !== login.toLowerCase()) continue;
    if (t.stale) {
      out.push(`REMINDER: ${t.holderAs}'s claim on ${t.id} is STALE (${t.claimMinutes}m without check-in) and open to takeover. Run \`node bin/flagline.mjs continue ${t.id}\` or release it.`);
    } else if (t.overdue) {
      out.push(`REMINDER: ${t.holderAs}'s claim on ${t.id} is ${t.claimMinutes}m old. Fill in notes and run \`node bin/flagline.mjs continue ${t.id}\` or \`release\`.`);
    }
  }

  if (out.length) console.log(`<flagline>\n${out.join('\n')}\n</flagline>`);
} catch {
  // Never disrupt prompt submission on network hiccups or rate limits.
}
