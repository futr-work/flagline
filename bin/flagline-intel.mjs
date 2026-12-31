#!/usr/bin/env node
// Flagline Intel CLI — reusable, typed findings stored in git under intel/<type>/ and announced via FOUND.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  PLACEHOLDER,
  blobUrl,
  commitAndPushFiles,
  findRoot,
  loadConfig,
  postSignal,
  resolveLogin,
  resolvePostAs,
  resolveRepo,
  stamp,
} from '../lib/common.js';
import {
  INTEL_STATUSES,
  assertIntelReady,
  buildFoundSignal,
  buildIntelMermaid,
  formatIntelLine,
  intelFilePath,
  listAllIntel,
  readIntelFile,
  safeSlug,
} from '../lib/intel.js';
import { assertNoSecrets } from '../lib/secrets.js';
import { TASK_ID_RE } from '../lib/state.js';

const root = findRoot();
const cfg = loadConfig(root);

function die(msg) {
  console.error(`flagline-intel: ${msg}`);
  process.exit(1);
}

function helpText() {
  return `flagline-intel — shared, typed findings under intel/<type>/

Commands
  add <type> <name> --task <group/id> [--summary "..."] [--value "..."]
      [--status ${INTEL_STATUSES.join('|')}] [--from a:b] [--leads-to c:d]
      Create a finding (publishes immediately if --summary is given, else creates draft)
  publish <file>...        Commit, push, and hoist FOUND for draft findings
  find <query>             Case-insensitive search across all findings
  show <type:name>         Print full finding details
  list [--type <type>]     List findings (one line each)
  map                      Emit Mermaid graph of from -> leads_to links

Types: ${cfg.intelTypes.join(' ')}`;
}

let worker = null;
const argv = [];
for (let i = 0; i < process.argv.slice(2).length; i++) {
  const tok = process.argv[i + 2];
  if (tok === '--worker') {
    worker = Number(process.argv[++i + 2]);
  } else {
    argv.push(tok);
  }
}

const [cmd = 'help', ...args] = argv;

function publishFiles(files) {
  const items = files.map((f) => assertIntelReady(readIntelFile(path.resolve(f))));
  const as = resolvePostAs(root, { worker });
  const repo = resolveRepo(root, cfg);
  const pushRes = commitAndPushFiles(root, cfg, items.map((i) => i.path), `intel: ${items.map((i) => i.id).join(', ')}`);
  for (const it of items) {
    const url = pushRes.published && pushRes.sha ? blobUrl(repo, pushRes.sha, root, it.path) : null;
    const posted = postSignal(root, cfg, buildFoundSignal(as, it, url));
    console.log(`Published ${it.id} (#${posted.id})`);
  }
}

try {
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    console.log(helpText());
  } else if (cmd === 'add') {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        task: { type: 'string' },
        summary: { type: 'string' },
        value: { type: 'string' },
        status: { type: 'string', default: 'untested' },
        from: { type: 'string', default: 'none' },
        'leads-to': { type: 'string', default: 'none' },
      },
    });
    const type = positionals[0];
    const slug = safeSlug(positionals.slice(1).join(' '));
    if (!cfg.intelTypes.includes(type) || !slug) {
      die(`usage: flagline-intel add <${cfg.intelTypes.join('|')}> <name> --task <group/id> --summary "..."`);
    }
    if (!TASK_ID_RE.test(values.task ?? '')) die('--task must be a valid <group/id>');
    if (!INTEL_STATUSES.includes(values.status)) die(`--status must be one of ${INTEL_STATUSES.join('|')}`);

    const login = resolveLogin(root);
    const as = resolvePostAs(root, { worker });
    const draft = values.summary === undefined;
    const summary = draft ? PLACEHOLDER : values.summary.replace(/\s+/g, ' ').trim();
    const id = `${type}:${slug}`;
    const content = `---
id: ${id}
status: ${values.status}
found_in: ${values.task}
by: ${as} (@${login})
value: ${values.value ?? 'none'}
from: ${values.from}
leads_to: ${values['leads-to']}
summary: ${summary}
---

## Evidence

${draft ? PLACEHOLDER : summary}
`;
    assertNoSecrets(content, id, cfg.secretPatterns);
    const file = intelFilePath(root, type, slug, login, stamp());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    if (draft) {
      console.log(`Draft created: ${path.relative(root, file)}\nFill it in, then run: flagline-intel publish ${path.relative(root, file)}`);
    } else {
      publishFiles([file]);
    }
  } else if (cmd === 'publish') {
    if (!args.length) die('usage: flagline-intel publish <file>...');
    publishFiles(args);
  } else if (cmd === 'find') {
    const q = args.join(' ').trim().toLowerCase();
    if (!q) die('usage: flagline-intel find <query>');
    const hits = listAllIntel(root).filter((it) => it.raw.toLowerCase().includes(q));
    console.log(hits.length ? hits.map(formatIntelLine).join('\n') : 'No matching findings.');
  } else if (cmd === 'show') {
    const target = args[0];
    if (!target) die('usage: flagline-intel show <type:name>');
    const match = listAllIntel(root).find((it) => it.id === target);
    if (!match) die(`finding not found: ${target}`);
    console.log(match.raw);
  } else if (cmd === 'list') {
    const { values } = parseArgs({ args, options: { type: { type: 'string' } } });
    let items = listAllIntel(root);
    if (values.type) items = items.filter((it) => it.type === values.type);
    console.log(items.length ? items.map(formatIntelLine).join('\n') : 'No findings recorded yet.');
  } else if (cmd === 'map') {
    const items = listAllIntel(root);
    console.log(buildIntelMermaid(items));
  } else {
    die(`unknown command "${cmd}". Run \`flagline-intel help\`.`);
  }
} catch (err) {
  die(err.message);
}
