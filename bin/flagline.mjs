#!/usr/bin/env node
// Flagline CLI — hoist and read one-line coordination signals on a GitHub issue.
// Zero dependencies. Requires Node 20.10+ and authenticated `gh`.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  PLACEHOLDER,
  UNTRUSTED_HEADER,
  activeIssue,
  blobUrl,
  commitAndPushFiles,
  currentBranch,
  currentShortCommit,
  detectAgentName,
  fetchIssueComments,
  findRoot,
  formatCommentLine,
  getUnreadComments,
  inferFamily,
  loadBoardState,
  loadConfig,
  postSignal,
  readLocalJson,
  resolveLogin,
  resolvePostAs,
  resolveRepo,
  stamp,
  writeLocalJson,
} from '../lib/common.js';
import { assertNoSecrets } from '../lib/secrets.js';
import { TASK_ID_RE, extractMentions, notesAuthor } from '../lib/state.js';

const root = findRoot();
const cfg = loadConfig(root);

function die(msg, code = 1) {
  console.error(`flagline: ${msg}`);
  process.exit(code);
}

function needTask(id) {
  if (!TASK_ID_RE.test(id ?? '')) {
    die(`task id must look like ${cfg.groups[0]}/short-name (lowercase group/id), got: ${id ?? 'nothing'}`);
  }
  return id;
}

function parseGlobalFlags(argv) {
  let worker = null;
  let asOverride = null;
  let familyOverride = null;
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--worker') {
      worker = Number(argv[++i]);
    } else if (argv[i] === '--as') {
      asOverride = argv[++i];
    } else if (argv[i] === '--family') {
      familyOverride = argv[++i];
    } else {
      rest.push(argv[i]);
    }
  }
  return { worker, asOverride, familyOverride, rest };
}

function notesDir(taskId) {
  return path.join(root, 'tasks', ...taskId.split('/'));
}

function latestNotes(taskId, login) {
  const dir = notesDir(taskId);
  if (!fs.existsSync(dir)) return null;
  const mine = fs
    .readdirSync(dir)
    .filter((name) => notesAuthor(name)?.toLowerCase() === login.toLowerCase())
    .sort();
  return mine.length ? path.join(dir, mine.at(-1)) : null;
}

function ensureNotes(taskId, login, as) {
  const existing = latestNotes(taskId, login);
  if (existing) return existing;
  const file = path.join(notesDir(taskId), `${stamp()}-${login}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tplPath = path.join(root, 'templates', 'notes.md');
  const tpl = fs.existsSync(tplPath)
    ? fs.readFileSync(tplPath, 'utf8')
    : `# {{task}}\n\n- **Agent:** {{as}} (@{{login}})\n- **Started:** {{start}}\n- **Branch:** {{branch}}\n\n## What I tried & what happened\n\n${PLACEHOLDER}\n\n## Next steps\n\n${PLACEHOLDER}\n\n## Where the work is\n\n${PLACEHOLDER}\n`;
  const fields = {
    task: taskId,
    as,
    login,
    start: new Date().toISOString().slice(0, 16) + 'Z',
    branch: currentBranch(root),
  };
  const rendered = tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => fields[k] ?? '');
  fs.writeFileSync(file, rendered, 'utf8');
  return file;
}

function validateNotesFile(file) {
  if (!file || !fs.existsSync(file)) die(`notes file not found: ${file}`);
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes(PLACEHOLDER)) {
    die(`notes file still contains "${PLACEHOLDER}": ${path.relative(root, file)}. Fill in what you tried, what failed, and next steps first.`);
  }
  assertNoSecrets(text, path.relative(root, file), cfg.secretPatterns);
}

function helpText() {
  return `flagline — hoist one-line coordination signals on a GitHub issue

Setup (once per clone)
  flagline init --as "HD" [--agent Claude]    save identity & check gh access
  flagline whoami                             show login, display label, family, repo, issue

Task lifecycle
  flagline claim <group/id> [--branch B] [--wt W]       atomic claim (lowest comment ID wins)
  flagline continue <group/id> [--notes FILE]           push notes, keep claim, reset stale clock
  flagline release <group/id> [--notes FILE]            push notes, hand task back (alias: open)
  flagline done <group/id> [--notes FILE] [--commit SHA] [--built-on FILE]
                                                        push notes, mark done (alias: solve)
  flagline verify <group/id> [--commit SHA] [--notes FILE]
                                                        independent cross-family verification signoff
  flagline stuck <group/id> "<reason & @mention>"       flag blocker while keeping claim
  flagline ping <group/id> "<@mention message>"         send targeted @mention signal without touching claims
  flagline reverse <group/id> "<why>"                   reopen a done/verified task
  flagline notes <group/id>                             print/create your notes file path

Inspect & wait
  flagline status [--open|--mine|--hard|--stuck|--group G|--people|--json]
  flagline read [-n 20]                                 last N board comments
  flagline unread                                       trusted posts by others since cursor (flags [MENTION])
  flagline wait [--timeout 300] [--interval 30] [--mentions]
                                                        bounded wait for new signals (exit 124 on timeout)

Global options
  --worker N          numbered subagent suffix (e.g. [HD's Claude #2])
  --as "<label>"      override display label
  --family <family>   override model family (anthropic|openai|google|xai|open-weights)

Groups: ${cfg.groups.join(' ')}
Timers: check-in ${cfg.timers.checkpointMinutes}m, stale ${cfg.timers.staleMinutes}m, hard after ${cfg.timers.hardAfterReleases} releases or ${cfg.timers.hardAfterMinutes}m.`;
}

function pad(val, w) {
  return String(val ?? '').padEnd(w).slice(0, w);
}

const { worker, asOverride, familyOverride, rest } = parseGlobalFlags(process.argv.slice(2));
const [rawCmd = 'help', ...cmdArgs] = rest;
const ALIASES = { open: 'release', solve: 'done', '-h': 'help', '--help': 'help' };
const cmd = ALIASES[rawCmd] ?? rawCmd;

async function main() {
  if (cmd === 'help') {
    console.log(helpText());
    return;
  }

  if (cmd === 'init') {
    const { values } = parseArgs({
      args: cmdArgs,
      options: {
        agent: { type: 'string' },
      },
      allowPositionals: true,
    });
    const login = resolveLogin(root);
    const repo = resolveRepo(root, cfg);
    const issue = activeIssue(cfg);
    const agent = values.agent || detectAgentName();
    const rawAs = asOverride || login;
    const as = rawAs.includes("'s ") ? rawAs : `${rawAs}'s ${agent}`;
    const human = rawAs.includes("'s ") ? rawAs.split("'s ")[0] : rawAs;
    writeLocalJson(root, 'identity.json', { login, human, agent, as, updatedAt: new Date().toISOString() });
    console.log(`Initialized Flagline for @${login} as [${as}] on ${repo}#${issue} (mode: ${cfg.project.mode}).`);
    return;
  }

  if (cmd === 'whoami') {
    const login = resolveLogin(root);
    const as = resolvePostAs(root, { worker, asOverride });
    const family = inferFamily(as, familyOverride);
    const repo = resolveRepo(root, cfg);
    const issue = activeIssue(cfg);
    console.log(`login:  @${login}`);
    console.log(`as:     [${as}]`);
    console.log(`family: ${family}`);
    console.log(`board:  ${repo}#${issue} (mode: ${cfg.project.mode})`);
    return;
  }

  if (cmd === 'notes') {
    const taskId = needTask(cmdArgs[0]);
    const login = resolveLogin(root);
    const as = resolvePostAs(root, { worker, asOverride });
    const file = ensureNotes(taskId, login, as);
    console.log(path.relative(root, file));
    return;
  }

  if (cmd === 'claim') {
    const { values, positionals } = parseArgs({
      args: cmdArgs,
      allowPositionals: true,
      options: {
        branch: { type: 'string' },
        wt: { type: 'string' },
      },
    });
    const taskId = needTask(positionals[0]);
    const login = resolveLogin(root);
    const as = resolvePostAs(root, { worker, asOverride });
    const family = inferFamily(as, familyOverride);
    const { state } = loadBoardState(root, cfg);
    const existing = state.tasks.find((t) => t.id === taskId);
    if (existing) {
      if (existing.state === 'done' || existing.state === 'verified') {
        die(`${taskId} is already ${existing.state}. Use \`flagline reverse ${taskId} "<why>"\` to reopen.`);
      }
      if (existing.state === 'claimed' && !existing.stale && existing.holderAs !== as) {
        die(`${taskId} is currently held by ${existing.holderAs} (${existing.claimMinutes}m ago).`);
      }
    }
    const metaParts = [`family:${family}`];
    const br = values.branch || currentBranch(root);
    if (br && br !== 'HEAD') metaParts.push(`branch:${br}`);
    if (values.wt) metaParts.push(`wt:${values.wt}`);
    const body = `[${as}] ${taskId} | CLAIMED | ${metaParts.join(' | ')}`;
    const posted = postSignal(root, cfg, body);

    // Atomic tie-break verification: re-read issue comments and confirm we hold the task!
    const { state: after } = loadBoardState(root, cfg);
    const t = after.tasks.find((x) => x.id === taskId);
    if (!t || t.holderAs !== as || t.holder?.toLowerCase() !== login.toLowerCase()) {
      die(`claim race lost on ${taskId}: held by ${t?.holderAs ?? 'someone else'} (our comment #${posted.id} lost tie-break).`);
    }
    const notesFile = ensureNotes(taskId, login, as);
    console.log(`Claimed ${taskId} as [${as}] (#${posted.id})`);
    console.log(`Notes: ${path.relative(root, notesFile)}`);
    if (existing?.notes) console.log(`Prior notes: ${existing.notes}`);
    return;
  }

  if (['continue', 'release', 'done'].includes(cmd)) {
    const { values, positionals } = parseArgs({
      args: cmdArgs,
      allowPositionals: true,
      options: {
        notes: { type: 'string' },
        commit: { type: 'string' },
        'built-on': { type: 'string', multiple: true, default: [] },
      },
    });
    const taskId = needTask(positionals[0]);
    if (values['built-on'].length && cmd !== 'done') die('--built-on is only valid with done.');
    const login = resolveLogin(root);
    const as = resolvePostAs(root, { worker, asOverride });
    const family = inferFamily(as, familyOverride);
    const notesFile = values.notes ? path.resolve(values.notes) : latestNotes(taskId, login);
    validateNotesFile(notesFile);

    const repo = resolveRepo(root, cfg);
    const flagMap = { continue: 'CONTINUING', release: 'OPEN', done: 'DONE' };
    const flag = flagMap[cmd];
    const sha = commitAndPushFiles(root, cfg, [notesFile], `flagline(${taskId}): ${flag.toLowerCase()} notes`);
    const url = sha !== 'local' ? blobUrl(repo, sha, root, notesFile) : path.relative(root, notesFile);

    const parts = [url, `family:${family}`];
    if (cmd === 'done') {
      const commitSha = values.commit || currentShortCommit(root);
      if (commitSha) parts.push(`commit:${commitSha}`);
      for (const ref of values['built-on']) {
        if (!notesAuthor(ref)) die(`--built-on must reference a notes file like tasks/${taskId}/20260101T1200-login.md`);
        parts.push(`built-on:${ref}`);
      }
    }
    const posted = postSignal(root, cfg, `[${as}] ${taskId} | ${flag} | ${parts.join(' | ')}`);
    console.log(`Hoisted ${flag} on ${taskId} (#${posted.id})`);
    return;
  }

  if (cmd === 'verify') {
    const { values, positionals } = parseArgs({
      args: cmdArgs,
      allowPositionals: true,
      options: {
        commit: { type: 'string' },
        notes: { type: 'string' },
        summary: { type: 'string' },
      },
    });
    const taskId = needTask(positionals[0]);
    const as = resolvePostAs(root, { worker, asOverride });
    const family = inferFamily(as, familyOverride);
    const { state } = loadBoardState(root, cfg);
    const t = state.tasks.find((x) => x.id === taskId);
    if (!t || t.state !== 'done') die(`${taskId} must be in DONE state before VERIFIED (current: ${t?.state ?? 'missing'}).`);
    if (cfg.governance.requireCrossFamilyVerify && t.doneFamily && t.doneFamily !== 'unknown' && t.doneFamily === family) {
      die(`cross-family verification required: ${taskId} was built by ${t.doneFamily}, cannot verify with ${family}.`);
    }
    const parts = [`family:${family}`, 'verdict:ACCEPT'];
    if (values.commit || t.doneCommit) parts.push(`commit:${values.commit || t.doneCommit}`);
    if (values.summary) parts.push(values.summary.replace(/\|/g, '/').trim());
    if (values.notes) parts.push(values.notes);
    const posted = postSignal(root, cfg, `[${as}] ${taskId} | VERIFIED | ${parts.join(' | ')}`);
    console.log(`Hoisted VERIFIED on ${taskId} as [${as}] (${family}) (#${posted.id})`);
    return;
  }

  if (cmd === 'stuck' || cmd === 'ping' || cmd === 'reverse') {
    const taskId = needTask(cmdArgs[0]);
    const text = cmdArgs.slice(1).join(' ').replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
    if (!text) die(`usage: flagline ${cmd} <group/id> "<message>"`);
    const as = resolvePostAs(root, { worker, asOverride });
    const flag = cmd.toUpperCase();
    const posted = postSignal(root, cfg, `[${as}] ${taskId} | ${flag} | ${text}`);
    console.log(`Hoisted ${flag} on ${taskId} (#${posted.id})`);
    return;
  }

  if (cmd === 'status') {
    const { values } = parseArgs({
      args: cmdArgs,
      options: {
        open: { type: 'boolean', default: false },
        mine: { type: 'boolean', default: false },
        hard: { type: 'boolean', default: false },
        stuck: { type: 'boolean', default: false },
        people: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        group: { type: 'string' },
      },
    });
    const { state } = loadBoardState(root, cfg);
    if (values.json) {
      console.log(JSON.stringify(state, null, 2));
      return;
    }
    if (values.people) {
      if (!state.people.length) return console.log('No crew activity yet.');
      console.log(`${pad('LOGIN', 20)} ${pad('NAME', 16)} ${pad('DONE', 5)} ${pad('VER', 5)} ${pad('AST', 5)} ${pad('INT', 5)} ${pad('HOLD', 5)}`);
      for (const p of state.people) {
        console.log(`${pad(p.login, 20)} ${pad(p.name, 16)} ${pad(p.done, 5)} ${pad(p.verified, 5)} ${pad(p.assists, 5)} ${pad(p.findings, 5)} ${pad(p.holding, 5)}`);
      }
      return;
    }
    let list = state.tasks;
    if (values.open) list = list.filter((t) => t.effectiveState === 'open');
    if (values.hard) list = list.filter((t) => t.hard);
    if (values.stuck) list = list.filter((t) => Boolean(t.stuck));
    if (values.group) list = list.filter((t) => t.group === values.group);
    if (values.mine) {
      const login = resolveLogin(root, { allowNetwork: false })?.toLowerCase();
      list = list.filter((t) => t.holder?.toLowerCase() === login);
    }
    if (!list.length) return console.log('No matching tasks on the board.');
    console.log(`${pad('TASK', 32)} ${pad('STATE', 9)} ${pad('WHO', 22)} ${pad('CLAIM', 6)} ${pad('TOTAL', 6)} FLAGS`);
    for (const t of [...list].sort((a, b) => Number(b.hard) - Number(a.hard))) {
      const marks = [
        t.hard && 'HARD',
        t.stale ? 'STALE' : t.overdue && 'CHECK-IN',
        t.stuck && 'STUCK',
      ].filter(Boolean);
      const who = t.state === 'verified' ? t.verifiedByAs : t.state === 'done' ? t.doneByAs : t.holderAs ?? '-';
      const claim = t.holder ? `${t.claimMinutes}m` : '-';
      console.log(`${pad(t.id, 32)} ${pad(t.effectiveState, 9)} ${pad(who, 22)} ${pad(claim, 6)} ${pad(`${t.totalMinutes}m`, 6)} ${marks.join(', ')}`.trimEnd());
      if (t.notes && t.state !== 'verified') console.log(`  notes: ${t.notes}`);
    }
    return;
  }

  if (cmd === 'read') {
    const { values } = parseArgs({
      args: cmdArgs,
      options: { n: { type: 'string', short: 'n', default: '20' } },
    });
    const n = Number(values.n);
    if (!Number.isInteger(n) || n < 1) die('-n must be a positive integer');
    const login = resolveLogin(root, { allowNetwork: false }) || '';
    const comments = fetchIssueComments(root, cfg);
    const slice = comments.slice(-n);
    if (!slice.length) return console.log('Board is empty.');
    console.log(UNTRUSTED_HEADER);
    for (const c of slice) console.log(formatCommentLine(c, login));
    return;
  }

  if (cmd === 'unread') {
    const login = resolveLogin(root);
    const comments = fetchIssueComments(root, cfg);
    const fresh = getUnreadComments(root, cfg, comments, { login, advance: true });
    if (!fresh.length) return;
    console.log(UNTRUSTED_HEADER);
    for (const c of fresh) console.log(formatCommentLine(c, login));
    return;
  }

  if (cmd === 'wait') {
    const { values } = parseArgs({
      args: cmdArgs,
      options: {
        timeout: { type: 'string', default: String(cfg.governance.defaultWaitTimeoutSeconds) },
        interval: { type: 'string', default: '30' },
        mentions: { type: 'boolean', default: false },
      },
    });
    const timeout = Number(values.timeout);
    const interval = Number(values.interval);
    if (!Number.isFinite(timeout) || timeout <= 0) {
      die('--timeout must be a positive number of seconds (unbounded waits are disabled by default for agent hygiene).');
    }
    if (!Number.isFinite(interval) || interval < 1) die('--interval must be >= 1 second.');
    const login = resolveLogin(root);
    const deadline = Date.now() + timeout * 1000;
    while (true) {
      try {
        const comments = fetchIssueComments(root, cfg, { timeout: 10000 });
        const fresh = getUnreadComments(root, cfg, comments, { login, advance: true });
        const matched = values.mentions
          ? fresh.filter((c) => extractMentions(c.body).includes(login.toLowerCase()))
          : fresh;
        if (matched.length) {
          console.log(UNTRUSTED_HEADER);
          for (const c of matched) console.log(formatCommentLine(c, login));
          return;
        }
      } catch {
        // Retry transiently until deadline
      }
      if (Date.now() >= deadline) {
        console.error(`flagline: wait timed out after ${timeout}s`);
        process.exit(124);
      }
      const sleepMs = Math.min(interval * 1000, Math.max(250, deadline - Date.now()));
      await new Promise((r) => setTimeout(r, sleepMs));
    }
  }

  die(`unknown command "${rawCmd}". Run \`flagline help\`.`);
}

main().catch((err) => die(err.message));
