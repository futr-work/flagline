#!/usr/bin/env node
// Zero-dependency HTTP server for the Flagline real-time board dashboard.
// Defaults to loopback 127.0.0.1 for safety (front with `tailscale serve` for remote access).
// Usage: node dashboard/server.mjs [--demo] [--host 127.0.0.1] [--port 4170]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fetchIssueComments, findRoot, loadConfig, resolveRepo } from '../lib/common.js';
import { listAllIntel } from '../lib/intel.js';
import { buildState } from '../lib/state.js';
import { buildDemoComments } from './demo-data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'",
};

export function createDashboardServer({ root = findRoot(), demo = false, cacheTtlMs = 15000 } = {}) {
  let cache = { at: 0, payload: null };

  function buildPayload() {
    const cfg = loadConfig(root);
    const now = Date.now();
    if (!demo && cache.payload && now - cache.at < cacheTtlMs) {
      return cache.payload;
    }
    let comments;
    let repo = 'demo/flagline';
    let sourceError = null;
    if (demo) {
      comments = buildDemoComments(now);
    } else {
      try {
        repo = resolveRepo(root, cfg);
        comments = fetchIssueComments(root, cfg, { timeout: 10000 });
      } catch {
        // Keep last good cached payload marked stale rather than showing an empty board
        if (cache.payload) {
          return {
            ...cache.payload,
            staleCache: true,
            sourceError: 'Unable to refresh from GitHub API; showing cached state.',
          };
        }
        sourceError = 'Unable to reach GitHub API (check gh auth status and repository config).';
        comments = [];
      }
    }
    const state = buildState(comments, {
      now,
      timers: cfg.timers,
      governance: cfg.governance,
      trustedAuthors: cfg.trustedAuthors,
    });
    const localIntel = demo
      ? [
          {
            id: 'endpoint:stripe-replay',
            type: 'endpoint',
            status: 'verified',
            foundIn: 'backend/webhook-replay',
            by: "Maya's Claude (@maya-dev)",
            summary: 'Idempotency-Key header is required on retries to avoid duplicate charges',
          },
          {
            id: 'blocker:rootless-cgroup',
            type: 'blocker',
            status: 'untested',
            foundIn: 'infra/rootless-berth',
            by: "Sam's Antigravity (@sam-infra)",
            summary: 'cgroup v2 delegation needed in systemd user slice before rootless container launch',
          },
        ]
      : listAllIntel(root).map(({ id, type, status, foundIn, by, summary }) => ({
          id,
          type,
          status,
          foundIn,
          by,
          summary,
        }));

    const payload = {
      demo,
      staleCache: false,
      repo,
      issues: cfg.project.issues,
      project: cfg.project,
      generatedAt: new Date(now).toISOString(),
      sourceError,
      state,
      intel: localIntel,
    };
    cache = { at: now, payload };
    return payload;
  }

  return http.createServer((req, res) => {
    try {
      let pathname;
      try {
        // Prefix single slash guard so malformed `GET //` returns 400 instead of crashing
        const rawUrl = String(req.url ?? '/');
        if (rawUrl.startsWith('//')) {
          res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
          res.end('Bad Request');
          return;
        }
        pathname = new URL(rawUrl, 'http://127.0.0.1').pathname;
      } catch {
        res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
        res.end('Bad Request');
        return;
      }

      if (pathname === '/health') {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, demo }));
        return;
      }

      if (pathname === '/api/state') {
        const payload = buildPayload();
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(payload));
        return;
      }

      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const safePath = path.resolve(PUBLIC_DIR, relPath);
      if (!safePath.startsWith(PUBLIC_DIR + path.sep) && safePath !== path.join(PUBLIC_DIR, 'index.html')) {
        res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
        res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(safePath);
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(safePath).pipe(res);
    } catch {
      res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      demo: { type: 'boolean', default: false },
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '4170' },
    },
  });
  const port = Number(values.port);
  const server = createDashboardServer({ demo: values.demo });
  server.listen(port, values.host, () => {
    console.log(`Flagline dashboard listening on http://${values.host}:${port} (${values.demo ? 'DEMO mode' : 'LIVE GitHub issue'})`);
  });
}
