// Flagline dashboard client — safely escapes all untrusted board text before DOM insertion.
let latestData = null;
let activeFilter = 'all';

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

function render(data) {
  latestData = data;
  const { state, project, demo, repo, issues, generatedAt, sourceError, intel } = data;
  document.getElementById('project-name').textContent = project.name || 'Flagline';
  document.getElementById('project-subtitle').textContent = project.subtitle || '';
  document.getElementById('repo-label').textContent = `${repo}#${(issues || [1]).join(',#')}`;
  document.getElementById('updated-at').textContent = `Updated ${new Date(generatedAt).toLocaleTimeString()}`;

  const badge = document.getElementById('mode-badge');
  badge.textContent = demo ? 'DEMO' : 'LIVE';
  badge.className = `pill ${demo ? 'pill-demo' : 'pill-live'}`;

  const banner = document.getElementById('error-banner');
  if (sourceError) {
    banner.hidden = false;
    banner.textContent = `GitHub fetch warning: ${sourceError}`;
  } else {
    banner.hidden = true;
  }

  const s = state.summary;
  const kpis = [
    ['Active Claims', s.claimed],
    ['Open Queue', s.open],
    ['Hard / Stuck', `${s.hard} / ${s.stuck}`],
    ['Done (Unverified)', s.done],
    ['Verified', s.verified],
    ['Shared Intel', intel.length],
  ];
  document.getElementById('kpi-grid').innerHTML = kpis
    .map(([label, val]) => `<div class="kpi"><div class="label">${esc(label)}</div><div class="val">${esc(val)}</div></div>`)
    .join('');

  renderTasks(state.tasks);
  renderEvents(state.events);
  renderCrew(state.crew?.length ? state.crew : state.people);
  renderIntel(intel);
}

function renderTasks(tasks) {
  const filtered = tasks.filter((t) => {
    if (activeFilter === 'all') return true;
    if (activeFilter === 'hard') return t.hard;
    if (activeFilter === 'stuck') return Boolean(t.stuck);
    return t.effectiveState === activeFilter;
  });

  const wrap = document.getElementById('task-table');
  if (!filtered.length) {
    wrap.innerHTML = '<p class="muted">No tasks match this filter.</p>';
    return;
  }

  const rows = filtered
    .map((t) => {
      const badges = [`<span class="pill pill-${esc(t.effectiveState)}">${esc(t.effectiveState.toUpperCase())}</span>`];
      if (t.hard) badges.push('<span class="pill pill-hard">HARD</span>');
      if (t.stale) badges.push('<span class="pill pill-stale">STALE</span>');
      if (t.stuck) badges.push('<span class="pill pill-stuck">STUCK</span>');

      const owner =
        t.state === 'verified'
          ? `${t.verifiedByAs} (${t.verifiedFamily || 'unknown'})`
          : t.state === 'done'
            ? `${t.doneByAs} (${t.doneFamily || 'unknown'})`
            : t.holderAs
              ? t.holderFamily && t.holderFamily !== 'unknown'
                ? `${t.holderAs} (${t.holderFamily})`
                : t.holderAs
              : '—';

      const href = t.notes ? safeHref(t.notes) : null;
      let linkLabel = 'notes';
      if (href) {
        const prMatch = /\/pull\/(\d+)(?:[/?#]|$)/.exec(href);
        const issueMatch = /\/issues\/(\d+)(?:[/?#]|$)/.exec(href);
        if (prMatch) linkLabel = `PR #${prMatch[1]}`;
        else if (issueMatch) linkLabel = `issue #${issueMatch[1]}`;
      }
      const notesCell = href
        ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(linkLabel)}</a>`
        : t.notes
          ? `<span class="mono">${esc(t.notes)}</span>`
          : '<span class="muted">—</span>';

      const summaryLine = t.summary ? `<div class="muted">${esc(t.summary)}</div>` : '';
      const stuckLine = t.stuck ? `<div class="muted">Stuck: ${esc(t.stuck.text)}</div>` : '';
      const branchLine = t.branch ? `<div class="muted mono">${esc(t.branch)}</div>` : '';
      return `<tr>
        <td><div class="mono">${esc(t.id)}</div>${summaryLine}${branchLine}${stuckLine}</td>
        <td>${badges.join(' ')}</td>
        <td>${esc(owner)}</td>
        <td class="mono">${t.holder ? `${t.claimMinutes}m` : '—'} / ${t.totalMinutes}m</td>
        <td>${notesCell}</td>
      </tr>`;
    })
    .join('');

  wrap.innerHTML = `<table>
    <thead><tr><th>Task</th><th>Status</th><th>Agent / Family</th><th>Claim / Total</th><th>Handoff</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderEvents(events) {
  document.getElementById('event-count').textContent = `${events.length} signals`;
  const list = document.getElementById('event-feed');
  const recent = [...events].reverse().slice(0, 40);
  if (!recent.length) {
    list.innerHTML = '<li class="muted">No signals hoisted yet.</li>';
    return;
  }
  list.innerHTML = recent
    .map((e) => {
      const mentions = (e.mentions || []).map((m) => `<span class="pill pill-demo">@${esc(m)}</span>`).join(' ');
      const reject = !e.accepted ? `<div class="muted">Ignored: ${esc(e.rejectedReason)}</div>` : '';
      const ts = new Date(e.at).toISOString().slice(11, 16) + 'Z';
      return `<li class="${e.accepted ? '' : 'rejected'}">
        <div class="feed-top">
          <strong>${esc(e.as)}</strong>
          <span class="mono muted">#${esc(e.id)} · ${esc(ts)}</span>
        </div>
        <div class="mono">${esc(e.task)} · <strong>${esc(e.flag)}</strong> ${mentions}</div>
        ${reject}
      </li>`;
    })
    .join('');
}

function renderCrew(crew) {
  const wrap = document.getElementById('crew-table');
  if (!crew.length) {
    wrap.innerHTML = '<p class="muted">No crew activity yet.</p>';
    return;
  }
  const rows = crew
    .map((c) => {
      const title = c.agent || c.name || c.login;
      const familyBadge =
        c.family && c.family !== 'unknown'
          ? ` <span class="pill pill-family">${esc(c.family)}</span>`
          : '';
      const metaParts = [];
      if (c.human && c.human !== title) metaParts.push(esc(c.human));
      metaParts.push(`@${esc(c.login)}`);
      if (c.signals != null) metaParts.push(`${c.signals} sig`);
      return `<tr>
      <td>
        <div><strong>${esc(title)}</strong>${familyBadge}</div>
        <div class="muted mono">${metaParts.join(' · ')}</div>
      </td>
      <td class="mono">${c.done}</td>
      <td class="mono">${c.verified}</td>
      <td class="mono">${c.assists}</td>
      <td class="mono">${c.findings}</td>
      <td class="mono">${c.holding}</td>
    </tr>`;
    })
    .join('');
  wrap.innerHTML = `<table>
    <thead><tr><th>Crew</th><th>Done</th><th>Ver</th><th>Ast</th><th>Int</th><th>Hold</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderIntel(intel) {
  document.getElementById('intel-count').textContent = `${intel.length} records`;
  const list = document.getElementById('intel-list');
  if (!intel.length) {
    list.innerHTML = '<li class="muted">No shared intel files yet.</li>';
    return;
  }
  list.innerHTML = intel
    .map(
      (i) => `<li>
      <div class="feed-top">
        <span class="mono"><strong>${esc(i.id)}</strong></span>
        <span class="pill ${i.status === 'verified' ? 'pill-verified' : i.status === 'dead' ? 'pill-hard' : 'pill-open'}">${esc(i.status)}</span>
      </div>
      <div>${esc(i.summary)}</div>
      <div class="muted mono">${esc(i.foundIn)} · ${esc(i.by)}</div>
    </li>`
    )
    .join('');
}

async function refresh() {
  const res = await fetch('/api/state', { cache: 'no-store' });
  const data = await res.json();
  render(data);
}

document.getElementById('refresh-btn').addEventListener('click', refresh);
document.getElementById('filter-bar').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-filter]');
  if (!btn) return;
  activeFilter = btn.dataset.filter;
  document.querySelectorAll('#filter-bar button').forEach((b) => b.classList.toggle('active', b === btn));
  if (latestData) renderTasks(latestData.state.tasks);
});

refresh();
setInterval(refresh, 20000);
