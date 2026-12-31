// Deterministic secret scanner for Flagline signals, notes, and intel files.
import { DEFAULT_SECRET_PATTERNS } from './config.js';

export function compilePatterns(patterns = DEFAULT_SECRET_PATTERNS) {
  const compiled = [];
  for (const raw of patterns) {
    if (!raw) continue;
    try {
      compiled.push({ source: raw, re: new RegExp(raw, 'g') });
    } catch (err) {
      throw new Error(`Invalid secretPattern regex "${raw}": ${err.message}`);
    }
  }
  return compiled;
}

/**
 * Scan text for secret-shaped strings.
 * Returns an array of matches with redacted previews (never echoes full secret).
 */
export function scanSecrets(text, patterns = DEFAULT_SECRET_PATTERNS) {
  const input = String(text ?? '');
  const hits = [];
  for (const { source, re } of compilePatterns(patterns)) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(input)) !== null) {
      const value = m[0];
      const preview = value.length <= 10 ? '***' : `${value.slice(0, 4)}…${value.slice(-3)}`;
      hits.push({ pattern: source, index: m.index, preview });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return hits;
}

export function assertNoSecrets(text, label, patterns = DEFAULT_SECRET_PATTERNS) {
  const hits = scanSecrets(text, patterns);
  if (hits.length) {
    const details = hits.slice(0, 3).map((h) => `${h.preview} (matched ${h.pattern})`).join(', ');
    throw new Error(`Refusing to publish ${label}: secret-shaped content detected (${details}). Remove credentials before posting.`);
  }
}
