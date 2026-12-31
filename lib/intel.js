// Shared intel file parser, validator, and Mermaid graph builder.
import fs from 'node:fs';
import path from 'node:path';
import { PLACEHOLDER } from './common.js';

export const INTEL_STATUSES = Object.freeze(['untested', 'verified', 'dead']);

export function safeSlug(input) {
  return String(input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function intelDir(root, type) {
  return path.join(root, 'intel', type);
}

export function intelFilePath(root, type, name, login, ts) {
  return path.join(intelDir(root, type), `${ts}-${name}-${login}.md`);
}

export function parseFrontmatter(content) {
  const text = String(content ?? '').replace(/\r/g, '');
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text.trim() };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    meta[key] = val;
  }
  return { meta, body: m[2].trim() };
}

export function readIntelFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  const splitList = (v) =>
    !v || v.toLowerCase() === 'none'
      ? []
      : v.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    path: filePath,
    id: meta.id ?? path.basename(filePath, '.md'),
    type: (meta.id ?? '').split(':')[0] || path.basename(path.dirname(filePath)),
    status: meta.status ?? 'untested',
    foundIn: meta.found_in ?? '',
    by: meta.by ?? '',
    value: meta.value ?? 'none',
    from: splitList(meta.from),
    leadsTo: splitList(meta.leads_to),
    summary: meta.summary ?? '',
    body,
    raw,
  };
}

export function assertIntelReady(item) {
  if (!item.summary || item.summary.includes(PLACEHOLDER)) {
    throw new Error(`Intel file ${item.path} still contains placeholder summary (${PLACEHOLDER}). Fill it in before publishing.`);
  }
  if (!INTEL_STATUSES.includes(item.status)) {
    throw new Error(`Invalid intel status "${item.status}" in ${item.path} (expected ${INTEL_STATUSES.join('|')}).`);
  }
  return item;
}

export function listAllIntel(root) {
  const base = path.join(root, 'intel');
  if (!fs.existsSync(base)) return [];
  const items = [];
  for (const typeEntry of fs.readdirSync(base, { withFileTypes: true })) {
    if (!typeEntry.isDirectory()) continue;
    const dir = path.join(base, typeEntry.name);
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.md')) continue;
      items.push(readIntelFile(path.join(dir, file)));
    }
  }
  return items.sort((a, b) => a.id.localeCompare(b.id));
}

export function formatIntelLine(item) {
  return `${item.id} [${item.status}] (${item.foundIn || '-'}) — ${item.summary}`;
}

export function buildFoundSignal(as, item, url) {
  const summary = item.summary.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
  const parts = [item.id, summary];
  if (url) parts.push(url);
  return `[${as}] ${item.foundIn} | FOUND | ${parts.join(' | ')}`;
}

export function buildIntelMermaid(items) {
  const lines = ['flowchart LR'];
  const nodeId = (id) => 'n_' + id.replace(/[^a-zA-Z0-9]/g, '_');
  for (const it of items) {
    const label = `${it.id} (${it.status})`.replace(/"/g, "'");
    lines.push(`  ${nodeId(it.id)}["${label}"]`);
  }
  for (const it of items) {
    for (const src of it.from) {
      lines.push(`  ${nodeId(src)} --> ${nodeId(it.id)}`);
    }
    for (const dst of it.leadsTo) {
      lines.push(`  ${nodeId(it.id)} --> ${nodeId(dst)}`);
    }
  }
  return lines.join('\n');
}
