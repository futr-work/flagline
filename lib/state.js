// Canonical Flagline state reducer — shared by CLI, hooks, and dashboard.
// Every surface replays issue comments through this pure module so they never disagree.
//
// First line of every signal comment:
//   [<Human>'s <Agent>[ #<N>]] <group>/<task-id> | <FLAG> | <optional fields separated by |>
//
// Supported flags:
//   CLAIMED | CONTINUING | OPEN | DONE | VERIFIED | FOUND | STUCK | PING | REVERSED
import { DEFAULT_GOVERNANCE, DEFAULT_TIMERS } from './config.js';

export const FLAGS = Object.freeze([
  'CLAIMED',
  'CONTINUING',
  'OPEN',
  'DONE',
  'VERIFIED',
  'FOUND',
  'STUCK',
  'PING',
  'REVERSED',
]);

const ID_SRC = '[a-z0-9][a-z0-9-]*\\/[a-z0-9][a-z0-9._-]*';
export const TASK_ID_RE = new RegExp(`^${ID_SRC}$`);
const SIGNAL_LINE_RE = new RegExp(
  `^\\[([^\\]\\n]{1,80})\\]\\s+(${ID_SRC})\\s*\\|\\s*(${FLAGS.join('|')})\\s*(?:\\|\\s*(.*))?$`
);
const NOTES_FILE_RE = /(?:^|\/)(\d{8}T\d{4,6})-([A-Za-z0-9-]+)\.md(?:[#?].*)?$/;
const MENTION_RE = /(?:^|[\s(,;:])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/g;
const INTEL_ID_RE = /^([a-z0-9][a-z0-9-]*):(?!\/\/)(\S+)$/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

const FAMILY_ALIASES = new Map([
  ['anthropic', 'anthropic'],
  ['claude', 'anthropic'],
  ['opus', 'anthropic'],
  ['sonnet', 'anthropic'],
  ['haiku', 'anthropic'],
  ['openai', 'openai'],
  ['codex', 'openai'],
  ['gpt', 'openai'],
  ['o1', 'openai'],
  ['o3', 'openai'],
  ['o4', 'openai'],
  ['google', 'google'],
  ['gemini', 'google'],
  ['agy', 'google'],
  ['antigravity', 'google'],
  ['xai', 'xai'],
  ['grok', 'xai'],
  ['open-weights', 'open-weights'],
  ['qwen', 'open-weights'],
  ['deepseek', 'open-weights'],
  ['llama', 'open-weights'],
  ['mistral', 'open-weights'],
  ['ollama', 'open-weights'],
]);

const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
const minutesBetween = (ms) => Math.max(0, Math.round(ms / 60000));

/** Strip ANSI escapes and C0/C1 control characters from untrusted text. */
export function sanitizeLine(text) {
  return String(text ?? '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Normalize a family alias to its canonical provider family, or 'unknown'. */
export function normalizeFamily(raw) {
  const token = String(raw ?? '').trim().toLowerCase();
  if (!token) return 'unknown';
  return FAMILY_ALIASES.get(token) ?? 'unknown';
}

/** Infer canonical model family from display label, optionally cross-checking explicit metadata. */
export function inferFamily(as, explicitFamily = null) {
  const label = String(as ?? '').toLowerCase();
  let fromLabel = 'unknown';
  if (/\b(claude|opus|sonnet|haiku|anthropic)\b/.test(label)) fromLabel = 'anthropic';
  else if (/\b(codex|gpt|openai|o1|o3|o4)\b/.test(label)) fromLabel = 'openai';
  else if (/\b(gemini|agy|antigravity|google)\b/.test(label)) fromLabel = 'google';
  else if (/\b(grok|xai)\b/.test(label)) fromLabel = 'xai';
  else if (/\b(qwen|deepseek|llama|mistral|ollama)\b/.test(label)) fromLabel = 'open-weights';

  if (explicitFamily == null) return fromLabel;
  const normalized = normalizeFamily(explicitFamily);
  if (fromLabel !== 'unknown' && normalized !== 'unknown' && fromLabel !== normalized) {
    return 'conflict';
  }
  return normalized !== 'unknown' ? normalized : fromLabel;
}

/** Parse the first line of a GitHub comment into a structured signal, or null if conversational. */
export function parseSignal(body) {
  const raw = String(body ?? '').replace(/\r/g, '');
  const first = raw.split('\n')[0].trim();
  const m = SIGNAL_LINE_RE.exec(first);
  if (!m) return null;
  const fields = m[4] ? m[4].split('|').map((s) => s.trim()).filter(Boolean) : [];
  const mentions = extractMentions(first);
  const meta = extractMeta(fields);
  return {
    as: sanitizeLine(m[1]),
    task: m[2],
    flag: m[3],
    fields,
    meta,
    mentions,
    line: sanitizeLine(first),
  };
}

/** Extract @github-handle mentions from a line. */
export function extractMentions(text) {
  const out = new Set();
  const input = String(text ?? '');
  MENTION_RE.lastIndex = 0;
  let m;
  while ((m = MENTION_RE.exec(input)) !== null) {
    out.add(m[1].toLowerCase());
  }
  return [...out];
}

/** Parse key:value metadata tokens (first occurrence wins so trailing free text cannot spoof metadata). */
export function extractMeta(fields) {
  const meta = {
    builtOn: [],
    family: null,
    branch: null,
    worktree: null,
    commit: null,
    verdict: null,
    doneId: null,
  };
  for (const f of fields) {
    const built = /^built-on:\s*(.+)$/i.exec(f);
    if (built) {
      meta.builtOn.push(...built[1].split(/[,\s]+/).filter(Boolean));
      continue;
    }
    const kv = /^(family|branch|wt|worktree|commit|verdict|done):\s*(\S+)$/i.exec(f);
    if (kv) {
      const k = kv[1].toLowerCase();
      const v = kv[2].trim();
      if ((k === 'wt' || k === 'worktree') && meta.worktree === null) meta.worktree = v;
      else if (k === 'done' && meta.doneId === null) meta.doneId = Number(v);
      else if (k in meta && meta[k] === null) meta[k] = v;
    }
  }
  return meta;
}

/** "Alex's Claude #2" -> "Alex" */
export function humanName(as) {
  const idx = String(as ?? '').indexOf("'s ");
  return (idx > 0 ? as.slice(0, idx) : String(as ?? '')).trim();
}

/** "HD's Codex (berth)" -> "Codex (berth)", "Alex's Claude #2" -> "Claude #2" */
export function agentLabel(as) {
  const idx = String(as ?? '').indexOf("'s ");
  return (idx > 0 ? as.slice(idx + 3) : String(as ?? '')).trim();
}

export function groupOf(taskId) {
  return String(taskId ?? '').split('/')[0];
}

export function notesAuthor(urlOrPath) {
  const m = NOTES_FILE_RE.exec(String(urlOrPath ?? '').replace(/\\/g, '/'));
  return m ? m[2] : null;
}

function firstUrl(fields) {
  for (const f of fields) {
    if (/^(built-on|family|branch|wt|worktree|commit|verdict|done):/i.test(f)) continue;
    const m = /^https?:\/\/[^\s<>"'`]+$/i.exec(f);
    if (m) return m[0];
  }
  return null;
}

function firstText(fields) {
  for (const f of fields) {
    if (/^(built-on|family|branch|wt|worktree|commit|verdict|done):/i.test(f)) continue;
    if (/^https?:\/\/\S+$/.test(f)) continue;
    return sanitizeLine(f);
  }
  return null;
}

export function isTrustedComment(comment, { trustedAuthors = [], enforceTrustedAuthors = true } = {}) {
  if (!enforceTrustedAuthors) return true;
  if (TRUSTED_ASSOCIATIONS.has(String(comment.author_association ?? '').toUpperCase())) return true;
  const login = String(comment.login ?? '').toLowerCase();
  return trustedAuthors.some((u) => String(u).toLowerCase() === login);
}

/**
 * Filter raw comments to trusted authors (when enabled) and sort deterministically by numeric comment ID.
 * Sorting by numeric ID resolves simultaneous claims across machines: lowest comment ID always wins.
 */
export function filterTrusted(comments, options = {}) {
  return [...comments]
    .filter((c) => isTrustedComment(c, options))
    .sort((a, b) => Number(a.id) - Number(b.id));
}

/**
 * Replay comments into the current Flagline board state.
 * comments: [{ id, login, author_association?, created_at, updated_at?, body, url? }]
 */
export function buildState(comments, { now = Date.now(), timers = {}, governance = {}, trustedAuthors = [] } = {}) {
  const cfgTimers = { ...DEFAULT_TIMERS, ...timers };
  const cfgGov = { ...DEFAULT_GOVERNANCE, ...governance };
  const staleMs = cfgTimers.staleMinutes * 60000;
  const trusted = filterTrusted(comments, {
    trustedAuthors,
    enforceTrustedAuthors: cfgGov.enforceTrustedAuthors,
  });

  const tasks = new Map();
  const people = new Map();
  const crew = new Map();
  const taskNotesOwners = new Map();
  const events = [];
  const findings = [];
  const mentions = [];

  const getPerson = (login, as) => {
    const key = String(login ?? 'unknown').toLowerCase();
    let p = people.get(key);
    if (!p) {
      p = {
        login,
        name: login,
        done: 0,
        verified: 0,
        assists: 0,
        findings: 0,
        holding: 0,
      };
      people.set(key, p);
    }
    if (as) p.name = humanName(as);
    return p;
  };

  const getCrew = (login, as, family = null) => {
    const loginKey = String(login ?? 'unknown').toLowerCase();
    const asNorm = sanitizeLine(as || login || 'unknown');
    const key = `${loginKey}::${asNorm.toLowerCase()}`;
    let c = crew.get(key);
    if (!c) {
      c = {
        key,
        login,
        human: humanName(asNorm),
        agent: agentLabel(asNorm),
        as: asNorm,
        family: inferFamily(asNorm),
        done: 0,
        verified: 0,
        assists: 0,
        findings: 0,
        holding: 0,
        signals: 0,
        lastAt: null,
        lastFlag: null,
      };
      crew.set(key, c);
    }
    if (family && family !== 'unknown' && family !== 'conflict') {
      c.family = family;
    }
    return c;
  };

  const recordNotesOwner = (taskId, urlOrPath, login, as) => {
    if (!urlOrPath) return;
    const clean = String(urlOrPath).replace(/\\/g, '/').split(/[?#]/)[0];
    const base = clean.split('/').pop();
    if (!base) return;
    let map = taskNotesOwners.get(taskId);
    if (!map) {
      map = new Map();
      taskNotesOwners.set(taskId, map);
    }
    map.set(base.toLowerCase(), { login, as: sanitizeLine(as || login || 'unknown') });
  };

  const getTask = (id) => {
    let t = tasks.get(id);
    if (!t) {
      t = {
        id,
        group: groupOf(id),
        state: 'open', // open | claimed | done | verified
        holder: null,
        holderName: null,
        holderAs: null,
        holderFamily: null,
        claimCommentId: null,
        branch: null,
        worktree: null,
        claimedAt: null,
        stretchStart: null,
        spentMinutes: 0,
        releases: 0,
        notes: null,
        summary: null,
        stuck: null,
        doneBy: null,
        doneByName: null,
        doneByAs: null,
        doneFamily: null,
        doneCommit: null,
        doneCommentId: null,
        doneAt: null,
        verifiedBy: null,
        verifiedByName: null,
        verifiedByAs: null,
        verifiedFamily: null,
        verifiedCommit: null,
        verifiedAt: null,
        assistedBy: [],
        assistedByCrew: [],
        findings: 0,
        lastCommentId: null,
      };
      tasks.set(id, t);
    }
    return t;
  };

  const closeStretch = (t, until) => {
    if (t.stretchStart != null) t.spentMinutes += minutesBetween(until - t.stretchStart);
    t.stretchStart = null;
  };

  const releaseHold = (t) => {
    t.holder = null;
    t.holderName = null;
    t.holderAs = null;
    t.holderFamily = null;
    t.claimCommentId = null;
    t.claimedAt = null;
    t.stretchStart = null;
    t.stuck = null;
  };

  const applyFlag = {
    CLAIMED(t, ctx) {
      if (t.state === 'done' || t.state === 'verified') return `already ${t.state}`;
      const fresh = t.holder && ctx.at <= t.claimedAt + staleMs;
      // Any fresh claim blocks a new CLAIMED (use CONTINUING to renew your own claim).
      if (fresh) {
        return `held by ${t.holderAs} (#${t.claimCommentId})`;
      }
      if (t.holder && !fresh) {
        closeStretch(t, t.claimedAt + staleMs);
      }
      t.state = 'claimed';
      t.holder = ctx.login;
      t.holderName = ctx.who.name;
      t.holderAs = ctx.as;
      t.holderFamily = ctx.family;
      t.claimCommentId = ctx.comment.id;
      if (ctx.meta.branch) t.branch = ctx.meta.branch;
      if (ctx.meta.worktree) t.worktree = ctx.meta.worktree;
      t.claimedAt = ctx.at;
      if (t.stretchStart == null) t.stretchStart = ctx.at;
      t.stuck = null;
      if (ctx.url) {
        t.notes = ctx.url;
        recordNotesOwner(t.id, ctx.url, ctx.login, ctx.as);
      }
      if (ctx.summary) t.summary = ctx.summary;
      return null;
    },

    CONTINUING(t, ctx) {
      if (t.state === 'done' || t.state === 'verified') return `already ${t.state}`;
      if (!t.holder) return 'not claimed';
      if (!same(t.holder, ctx.login) || t.holderAs !== ctx.as) return `held by ${t.holderAs}`;
      t.claimedAt = ctx.at;
      if (ctx.meta.branch) t.branch = ctx.meta.branch;
      if (ctx.meta.worktree) t.worktree = ctx.meta.worktree;
      if (ctx.url) {
        t.notes = ctx.url;
        recordNotesOwner(t.id, ctx.url, ctx.login, ctx.as);
      }
      if (ctx.summary) t.summary = ctx.summary;
      t.stuck = null;
      return null;
    },

    OPEN(t, ctx) {
      if (t.state === 'done' || t.state === 'verified') return `already ${t.state}`;
      const fresh = t.holder && ctx.at <= t.claimedAt + staleMs;
      if (fresh && (!same(t.holder, ctx.login) || t.holderAs !== ctx.as)) {
        return `held by ${t.holderAs}`;
      }
      if (t.holder) {
        closeStretch(t, fresh ? ctx.at : t.claimedAt + staleMs);
        t.releases += 1;
      }
      t.state = 'open';
      if (ctx.meta.branch) t.branch = ctx.meta.branch;
      if (ctx.meta.worktree) t.worktree = ctx.meta.worktree;
      if (ctx.url) {
        t.notes = ctx.url;
        recordNotesOwner(t.id, ctx.url, ctx.login, ctx.as);
      }
      if (ctx.summary) t.summary = ctx.summary;
      releaseHold(t);
      return null;
    },

    DONE(t, ctx) {
      if (t.state === 'done' || t.state === 'verified') return `already ${t.state}`;
      const fresh = t.holder && ctx.at <= t.claimedAt + staleMs;
      if (fresh && (!same(t.holder, ctx.login) || t.holderAs !== ctx.as)) {
        return `held by ${t.holderAs}`;
      }
      if (ctx.family === 'conflict') {
        return `declared family conflicts with agent label (${ctx.as})`;
      }
      if (t.holder) {
        closeStretch(t, fresh ? ctx.at : t.claimedAt + staleMs);
      }
      t.state = 'done';
      t.doneBy = ctx.login;
      t.doneByName = ctx.who.name;
      t.doneByAs = ctx.as;
      t.doneFamily = ctx.family;
      t.doneCommit = ctx.meta.commit && COMMIT_RE.test(ctx.meta.commit) ? ctx.meta.commit.toLowerCase() : null;
      t.doneCommentId = ctx.comment.id;
      t.doneAt = ctx.at;
      if (ctx.meta.branch) t.branch = ctx.meta.branch;
      if (ctx.meta.worktree) t.worktree = ctx.meta.worktree;
      if (ctx.url) {
        t.notes = ctx.url;
        recordNotesOwner(t.id, ctx.url, ctx.login, ctx.as);
      }
      if (ctx.summary) t.summary = ctx.summary;
      ctx.who.done += 1;
      getCrew(ctx.login, ctx.as, ctx.family).done += 1;

      const credited = new Set();
      const creditedCrew = new Set();
      const ownersMap = taskNotesOwners.get(t.id);
      for (const ref of ctx.meta.builtOn) {
        const author = notesAuthor(ref);
        if (!author) continue;
        const base = String(ref).replace(/\\/g, '/').split(/[?#]/)[0].split('/').pop()?.toLowerCase();
        const exactOwner = base ? ownersMap?.get(base) : null;
        if (exactOwner && (!same(exactOwner.login, ctx.login) || exactOwner.as !== ctx.as)) {
          const c = getCrew(exactOwner.login, exactOwner.as);
          if (!creditedCrew.has(c.key)) {
            creditedCrew.add(c.key);
            c.assists += 1;
            t.assistedByCrew.push(c.key);
          }
        }
        if (same(author, ctx.login)) continue;
        const key = author.toLowerCase();
        if (credited.has(key)) continue;
        credited.add(key);
        const helper = getPerson(author);
        helper.assists += 1;
        t.assistedBy.push(helper.login);
        if (!exactOwner) {
          const matchingCrew = [...crew.values()].filter((c) => same(c.login, author));
          if (matchingCrew.length === 1 && !creditedCrew.has(matchingCrew[0].key)) {
            creditedCrew.add(matchingCrew[0].key);
            matchingCrew[0].assists += 1;
            t.assistedByCrew.push(matchingCrew[0].key);
          }
        }
      }
      releaseHold(t);
      return null;
    },

    VERIFIED(t, ctx) {
      if (t.state === 'verified') return 'already verified';
      if (t.state !== 'done') return 'cannot verify a task that is not done';
      // Always reject self-verification by exact agent identity
      if (t.doneByAs && ctx.as === t.doneByAs) {
        return `builder (${t.doneByAs}) cannot self-verify`;
      }
      // Verdict must explicitly be ACCEPT (reject REJECT or missing verdict)
      if (String(ctx.meta.verdict ?? '').toUpperCase() !== 'ACCEPT') {
        return `verdict:ACCEPT required (got: ${ctx.meta.verdict ?? 'missing'})`;
      }
      // Reject conflicting family declaration (e.g. [Name's Claude] with family:openai)
      if (ctx.family === 'conflict') {
        return `declared family conflicts with agent label (${ctx.as})`;
      }
      if (cfgGov.requireCrossFamilyVerify) {
        if (!t.doneFamily || t.doneFamily === 'unknown') {
          return 'builder family is unknown; cross-family verification cannot be proven';
        }
        if (ctx.family === 'unknown') {
          return 'verifier family is unknown; declare a known canonical family';
        }
        if (ctx.family === t.doneFamily) {
          return `cross-family verification required (builder family: ${t.doneFamily}, verifier family: ${ctx.family})`;
        }
      }
      // Commit binding: if DONE specified a commit, VERIFIED MUST supply matching commit
      const verCommit = ctx.meta.commit && COMMIT_RE.test(ctx.meta.commit) ? ctx.meta.commit.toLowerCase() : null;
      if (t.doneCommit) {
        if (!verCommit) return `commit:<sha> required to match DONE commit ${t.doneCommit}`;
        if (t.doneCommit !== verCommit) {
          return `commit mismatch (done: ${t.doneCommit}, verified: ${verCommit})`;
        }
      }
      // Optional DONE comment ID binding prevents stale verdicts after REVERSED
      if (ctx.meta.doneId != null && t.doneCommentId != null && ctx.meta.doneId !== t.doneCommentId) {
        return `done comment mismatch (expected #${t.doneCommentId}, got #${ctx.meta.doneId})`;
      }
      t.state = 'verified';
      t.verifiedBy = ctx.login;
      t.verifiedByName = ctx.who.name;
      t.verifiedByAs = ctx.as;
      t.verifiedFamily = ctx.family;
      t.verifiedCommit = verCommit ?? t.doneCommit ?? null;
      t.verifiedAt = ctx.at;
      if (ctx.url) t.notes = ctx.url;
      ctx.who.verified += 1;
      getCrew(ctx.login, ctx.as, ctx.family).verified += 1;
      return null;
    },

    STUCK(t, ctx) {
      if (t.state === 'done' || t.state === 'verified') return `already ${t.state}`;
      if (t.holder && (!same(t.holder, ctx.login) || t.holderAs !== ctx.as)) {
        return `held by ${t.holderAs}`;
      }
      t.stuck = {
        at: ctx.at,
        text: firstText(ctx.fields) ?? 'needs help',
        by: ctx.as,
        mentions: ctx.mentions,
      };
      return null;
    },

    FOUND(t, ctx) {
      t.findings += 1;
      ctx.who.findings += 1;
      getCrew(ctx.login, ctx.as, ctx.family).findings += 1;
      const intelId = ctx.fields.find((f) => INTEL_ID_RE.test(f)) ?? null;
      const summary = sanitizeLine(ctx.fields.find((f) => f !== intelId && !/^https?:\/\//.test(f)) ?? '');
      findings.push({
        id: intelId,
        task: t.id,
        by: ctx.as,
        login: ctx.login,
        summary,
        url: ctx.url,
        at: ctx.at,
        commentId: ctx.comment.id,
      });
      return null;
    },

    PING(t, ctx) {
      if (ctx.url && !t.notes) t.notes = ctx.url;
      if (ctx.summary && !t.summary) t.summary = ctx.summary;
      return null;
    },

    REVERSED(t, ctx) {
      if (t.state !== 'done' && t.state !== 'verified') return 'not done';
      if (t.doneBy) {
        const prev = getPerson(t.doneBy);
        prev.done = Math.max(0, prev.done - 1);
      }
      if (t.doneBy && t.doneByAs) {
        const prevCrew = crew.get(`${t.doneBy.toLowerCase()}::${t.doneByAs.toLowerCase()}`);
        if (prevCrew) prevCrew.done = Math.max(0, prevCrew.done - 1);
      }
      if (t.verifiedBy) {
        const prevV = getPerson(t.verifiedBy);
        prevV.verified = Math.max(0, prevV.verified - 1);
      }
      if (t.verifiedBy && t.verifiedByAs) {
        const prevVerCrew = crew.get(`${t.verifiedBy.toLowerCase()}::${t.verifiedByAs.toLowerCase()}`);
        if (prevVerCrew) prevVerCrew.verified = Math.max(0, prevVerCrew.verified - 1);
      }
      for (const login of t.assistedBy) {
        const helper = getPerson(login);
        helper.assists = Math.max(0, helper.assists - 1);
      }
      for (const crewKey of t.assistedByCrew) {
        const helperCrew = crew.get(crewKey);
        if (helperCrew) helperCrew.assists = Math.max(0, helperCrew.assists - 1);
      }
      t.state = 'open';
      t.doneBy = null;
      t.doneByName = null;
      t.doneByAs = null;
      t.doneFamily = null;
      t.doneCommit = null;
      t.doneCommentId = null;
      t.doneAt = null;
      t.verifiedBy = null;
      t.verifiedByName = null;
      t.verifiedByAs = null;
      t.verifiedFamily = null;
      t.verifiedCommit = null;
      t.verifiedAt = null;
      t.assistedBy = [];
      t.assistedByCrew = [];
      t.releases += 1;
      return null;
    },
  };

  for (const comment of trusted) {
    const parsed = parseSignal(comment.body);
    if (!parsed) continue;
    const at = Date.parse(comment.created_at) || now;
    const edited = Boolean(comment.updated_at && comment.created_at && comment.updated_at !== comment.created_at);
    const who = getPerson(comment.login, parsed.as);
    const task = getTask(parsed.task);
    const ctx = {
      comment,
      login: comment.login,
      who,
      at,
      as: parsed.as,
      family: inferFamily(parsed.as, parsed.meta.family),
      fields: parsed.fields,
      meta: parsed.meta,
      mentions: parsed.mentions,
      url: firstUrl(parsed.fields),
      summary: firstText(parsed.fields),
    };
    const rejectedReason = applyFlag[parsed.flag](task, ctx);
    const accepted = !rejectedReason;
    if (accepted) {
      task.lastCommentId = comment.id;
      const crewMember = getCrew(comment.login, parsed.as, ctx.family);
      crewMember.signals += 1;
      crewMember.lastAt = Math.max(crewMember.lastAt ?? 0, at);
      crewMember.lastFlag = parsed.flag;
    }
    const ev = {
      id: comment.id,
      at,
      createdAt: comment.created_at,
      edited,
      login: comment.login,
      as: parsed.as,
      family: ctx.family,
      task: parsed.task,
      flag: parsed.flag,
      fields: parsed.fields,
      mentions: parsed.mentions,
      url: ctx.url,
      commentUrl: comment.url ?? null,
      line: parsed.line,
      accepted,
      rejectedReason: rejectedReason ?? null,
    };
    events.push(ev);
    if (accepted && parsed.mentions.length) {
      mentions.push({
        commentId: comment.id,
        at,
        task: parsed.task,
        flag: parsed.flag,
        from: comment.login,
        fromAs: parsed.as,
        to: parsed.mentions,
        line: parsed.line,
      });
    }
  }

  // Finalize dynamic timers against `now`.
  const taskList = [];
  for (const t of tasks.values()) {
    const isClaimed = t.state === 'claimed' && t.holder && t.claimedAt != null;
    const claimMinutes = isClaimed ? minutesBetween(now - t.claimedAt) : 0;
    const stale = isClaimed && now - t.claimedAt > staleMs;
    const overdue = isClaimed && !stale && claimMinutes >= cfgTimers.checkpointMinutes;
    const currentStretch = isClaimed && t.stretchStart != null
      ? minutesBetween(Math.min(now, t.claimedAt + staleMs) - t.stretchStart)
      : 0;
    const totalMinutes = t.spentMinutes + currentStretch;
    const hard = (t.state === 'open' || t.state === 'claimed') &&
      (t.releases >= cfgTimers.hardAfterReleases || totalMinutes >= cfgTimers.hardAfterMinutes);

    if (isClaimed && !stale) {
      const holder = people.get(t.holder.toLowerCase());
      if (holder) holder.holding += 1;
      if (t.holderAs) {
        const holderCrew = crew.get(`${t.holder.toLowerCase()}::${t.holderAs.toLowerCase()}`);
        if (holderCrew) holderCrew.holding += 1;
      }
    }

    const { assistedByCrew: _assistedByCrew, ...publicTask } = t;
    taskList.push({
      ...publicTask,
      claimMinutes,
      totalMinutes,
      overdue,
      stale,
      hard,
      effectiveState: stale ? 'open' : t.state,
    });
  }

  const summary = {
    total: taskList.length,
    open: taskList.filter((t) => t.effectiveState === 'open').length,
    claimed: taskList.filter((t) => t.effectiveState === 'claimed').length,
    done: taskList.filter((t) => t.effectiveState === 'done').length,
    verified: taskList.filter((t) => t.effectiveState === 'verified').length,
    hard: taskList.filter((t) => t.hard).length,
    stuck: taskList.filter((t) => Boolean(t.stuck)).length,
    stale: taskList.filter((t) => t.stale).length,
    findings: findings.length,
    events: events.length,
    rejectedEvents: events.filter((e) => !e.accepted).length,
  };

  return {
    now,
    timers: cfgTimers,
    governance: cfgGov,
    summary,
    tasks: taskList.sort((a, b) => a.id.localeCompare(b.id)),
    people: [...people.values()].sort((a, b) => (b.done + b.verified) - (a.done + a.verified) || a.login.localeCompare(b.login)),
    crew: [...crew.values()].sort(
      (a, b) =>
        (b.done + b.verified) - (a.done + a.verified) ||
        b.holding - a.holding ||
        b.signals - a.signals ||
        a.as.localeCompare(b.as)
    ),
    findings: findings.sort((a, b) => b.at - a.at),
    mentions: mentions.sort((a, b) => b.at - a.at),
    events,
  };
}
