// Configuration defaults, loading, and validation for Flagline.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_TIMERS = Object.freeze({
  checkpointMinutes: 30,
  staleMinutes: 45,
  hardAfterReleases: 2,
  hardAfterMinutes: 60,
});

export const DEFAULT_GOVERNANCE = Object.freeze({
  requireCrossFamilyVerify: true,
  enforceTrustedAuthors: true,
  defaultWaitTimeoutSeconds: 300,
});

export const DEFAULT_SECRET_PATTERNS = Object.freeze([
  'gh[pousr]_[A-Za-z0-9]{36,}',
  'github_pat_[A-Za-z0-9_]{40,}',
  '(AKIA|ASIA)[0-9A-Z]{16}',
  'sk-[A-Za-z0-9_-]{20,}',
  'sk_live_[A-Za-z0-9]{20,}',
  'xox[abprs]-[A-Za-z0-9-]{10,}',
  'AIza[0-9A-Za-z_-]{35}',
  '-----BEGIN [A-Z ]*PRIVATE KEY-----',
]);

export const DEFAULT_CONFIG = Object.freeze({
  project: {
    name: 'Flagline',
    subtitle: 'Signal flags on one GitHub issue for every human and coding agent',
    accentColor: '#F5B73B',
    repo: '',
    issues: [1],
    mode: 'repo', // 'repo' | 'worktree-safe'
  },
  groups: ['backend', 'frontend', 'infra', 'ops', 'docs', 'research', 'other'],
  intelTypes: ['finding', 'endpoint', 'schema', 'decision', 'blocker', 'artifact', 'note'],
  timers: DEFAULT_TIMERS,
  governance: DEFAULT_GOVERNANCE,
  trustedAuthors: [],
  secretPatterns: [...DEFAULT_SECRET_PATTERNS],
});

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

export function mergeConfig(raw = {}) {
  const project = { ...DEFAULT_CONFIG.project, ...(raw.project ?? {}) };
  const timers = { ...DEFAULT_TIMERS, ...(raw.timers ?? {}) };
  const governance = { ...DEFAULT_GOVERNANCE, ...(raw.governance ?? {}) };
  const groups = Array.isArray(raw.groups) && raw.groups.length ? raw.groups : [...DEFAULT_CONFIG.groups];
  const intelTypes = Array.isArray(raw.intelTypes) && raw.intelTypes.length ? raw.intelTypes : [...DEFAULT_CONFIG.intelTypes];
  const trustedAuthors = Array.isArray(raw.trustedAuthors) ? raw.trustedAuthors.map((s) => String(s).trim()).filter(Boolean) : [];
  const secretPatterns = Array.isArray(raw.secretPatterns) ? raw.secretPatterns : [...DEFAULT_SECRET_PATTERNS];

  if (project.repo && !REPO_RE.test(project.repo)) {
    throw new Error(`Invalid project.repo in flagline.config.json: ${project.repo}`);
  }
  if (!Array.isArray(project.issues) || !project.issues.length || project.issues.some((n) => !Number.isInteger(n) || n < 1)) {
    throw new Error('project.issues must be a non-empty array of positive integers');
  }
  if (!['repo', 'worktree-safe'].includes(project.mode)) {
    throw new Error(`project.mode must be "repo" or "worktree-safe", got "${project.mode}"`);
  }
  for (const g of groups) {
    if (!SLUG_RE.test(g)) throw new Error(`Invalid group slug: ${g}`);
  }
  for (const t of intelTypes) {
    if (!SLUG_RE.test(t)) throw new Error(`Invalid intelType slug: ${t}`);
  }
  for (const key of ['checkpointMinutes', 'staleMinutes', 'hardAfterReleases', 'hardAfterMinutes']) {
    if (!Number.isFinite(timers[key]) || timers[key] <= 0) {
      throw new Error(`timers.${key} must be a positive number`);
    }
  }
  if (timers.staleMinutes < timers.checkpointMinutes) {
    throw new Error('timers.staleMinutes must be >= timers.checkpointMinutes');
  }
  return { project, groups, intelTypes, timers, governance, trustedAuthors, secretPatterns };
}

export function loadConfig(rootDir) {
  const cfgPath = path.join(rootDir, 'flagline.config.json');
  if (!fs.existsSync(cfgPath)) return mergeConfig({});
  const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  return mergeConfig(parsed);
}
