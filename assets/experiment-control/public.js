'use strict';
const byId = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const active = new Set(['running','starting','stopping','queued','retry_wait']);
let current = null;
let config = null;
let detailId = null;
const date = value => value ? new Date(value * 1000).toLocaleString() : '—';
const number = value => Number.isFinite(value) ? value.toLocaleString() : '—';
function eta(value) {
  if (!Number.isFinite(value)) return 'ETA unknown';
  const m = Math.max(1, Math.ceil(value / 60));
  if (m >= 1440) return `~${Math.floor(m/1440)}d ${Math.floor(m%1440/60)}h left`;
  return m >= 60 ? `~${Math.floor(m/60)}h ${m%60}m left` : `~${m}m left`;
}
const badge = state => `<span class="badge ${esc(state)}">${esc(state)}</span>`;
const latest = experiment => experiment.attempts.at(-1);
const groupName = id => current.groups.find(g => g.id === id)?.name ?? id;
const progressText = progress => progress ? `${number(progress.completed)} / ${number(progress.total)}` : 'Waiting for progress';
function lossText(progress) {
  const metrics = progress?.metrics ?? {};
  const loss = metrics['train/loss'] ?? metrics['loss/total'] ?? metrics.loss;
  return Number.isFinite(loss) ? loss.toFixed(6) : '—';
}
function safeSwanLab(url) {
  try { const parsed = new URL(url); return parsed.protocol === 'https:' && parsed.hostname === 'swanlab.cn' ? parsed.href : null; }
  catch { return null; }
}
function trackingLink(attempt) {
  const url = safeSwanLab(attempt?.swanlab_url);
  return url ? `<a href="${esc(url)}" rel="noopener" target="_blank">SwanLab ↗</a>` : '—';
}
let server, pending;
const legacy = {'b300-1':'port1020','b300-2':'port1019'};
const noteServer = {port1020:'b300-1',port1019:'b300-2'};
const noteKey = id => 'quarc:notes:v1:' + (noteServer[server] || server) + ':' + id;
function readNote(id) {
  try { return localStorage.getItem(noteKey(id)) || ''; } catch { return ''; }
}
function preview(e) {
  if (!e) return '';
  const text = readNote(e.id).trim() || e.summary || e.description;
  return text ? `<p class="note-preview">${esc(text)}</p>` : '';
}
function renderQueue() {
  if (!current) return;
  const group = byId('group-filter').value;
  const filter = byId('state-filter').value;
  const query = byId('search').value.trim().toLowerCase();
  const experiments = current.experiments.filter(e =>
    (!byId('noted').checked || readNote(e.id).trim()) &&
    (!query || [e.name,e.id,e.display_title,e.summary,e.description,groupName(e.group_id),readNote(e.id)]
      .some(item => item?.toLowerCase().includes(query))) && (!group || e.group_id === group) &&
    (!filter || (filter === 'active' ? active.has(e.state) : e.state === filter)));
  byId('experiments').innerHTML = experiments.map(e => `<tr>
    <td><button class="name-button" data-detail="${esc(e.id)}">${esc(e.name)}</button><small>${esc(e.id)}</small>${preview(e)}</td>
    <td>${esc(groupName(e.group_id))}</td><td>${badge(e.state)}</td>
    <td class="progress-cell">${esc(progressText(e.progress))}<small>${active.has(e.state) ? esc(eta(e.eta_seconds)) : ''}</small></td>
    <td>${lossText(e.progress)}</td><td>${number(e.attempt_count)}</td><td>${trackingLink(latest(e))}</td></tr>`).join('');
  byId('queue-empty').hidden = experiments.length > 0;
}
function renderDetails() {
  if (!detailId || !current) return;
  const e = current.experiments.find(item => item.id === detailId);
  if (!e) return;
  byId('detail-title').textContent = e.name;
  const group = current.groups.find(g => g.id === e.group_id);
  const fields = [...new Set([e.display_title,e.summary,e.description,group?.purpose].filter(x => x && x !== e.name))];
  byId('context').innerHTML = fields.length ? '<h3>Experiment notes</h3>' + fields.map(v => `<p>${esc(v)}</p>`).join('') : '';
  byId('detail-body').innerHTML = `<dl class="detail-grid"><dt>Server</dt><dd>${server.replace('port','Port')}</dd><dt>Experiment ID</dt><dd>${esc(e.id)}</dd><dt>Group</dt><dd>${esc(groupName(e.group_id))}</dd>
    <dt>State</dt><dd>${badge(e.state)}</dd><dt>Progress</dt><dd>${esc(progressText(e.progress))}</dd>
    <dt>Latest loss</dt><dd>${lossText(e.progress)}</dd></dl><h3>Attempt history</h3>` + e.attempts.map(a =>
    `<div class="attempt">Attempt ${number(a.number)} / GPU ${esc(a.gpus.join(', '))} / ${badge(a.state)}
    <p class="muted">Started ${esc(date(a.started))}${a.ended ? ` / Ended ${esc(date(a.ended))}` : ''}</p>
    <p>${trackingLink(a)}</p></div>`).join('');
}
// Historical GPU assignments on queued/retried attempts do not own a device.
function currentGpuExperiment(experiments, index) {
  const priority = {running: 0, stopping: 1, starting: 2};
  return experiments.filter(e => {
    const attempt = latest(e);
    return Object.hasOwn(priority, e.state) &&
      attempt && Object.hasOwn(priority, attempt.state) &&
      attempt.ended == null && attempt.gpus.includes(index);
  }).sort((a, b) => priority[a.state] - priority[b.state])[0];
}
function renderStorage(storage) {
  for (const key of ['local','shared']) {
    const disk = storage?.[key];
    const label = byId(key+'-space'), meter = byId(key+'-meter');
    const free = disk?.available_bytes, total = disk?.total_bytes;
    meter.hidden = !(Number.isFinite(free) && Number.isFinite(total) && total > 0 && free >= 0 && free <= total);
    label.classList.toggle('low', !meter.hidden && free / total < 0.1);
    label.textContent = meter.hidden ? '—' : `${(free/1e12).toFixed(2)} TB free / ${(total/1e12).toFixed(2)} TB`;
    if (!meter.hidden) {
      meter.value = 1 - free / total;
      meter.title = (100 * meter.value).toFixed(1) + '% used';
    }
  }
}
function renderStatus(value) {
  renderStorage(value.storage);
  current = value;
  const stale = value.stale || !value.as_of || Date.now() / 1000 - value.as_of > 25;
  byId('connection').textContent = stale ? 'Stale snapshot' : 'Live / read only';
  byId('connection').style.color = stale ? '#e4cb82' : '';
  const counts = value.counts;
  byId('running-count').textContent = (counts.running ?? 0) + (counts.starting ?? 0) + (counts.stopping ?? 0);
  byId('queued-count').textContent = (counts.queued ?? 0) + (counts.retry_wait ?? 0);
  byId('completed-count').textContent = counts.completed ?? 0;
  byId('failed-count').textContent = (counts.failed ?? 0) + (counts.blocked ?? 0);
  byId('gpu-count').textContent = value.inventory.devices.length;
  byId('observed').textContent = `Observed ${date(value.inventory.observed_at)}`;
  renderCards();
  byId('group-count').textContent = value.groups.length;
  renderGroups(value);
  return stale;
}
function renderCards() {
  const value = current;
  byId('gpus').innerHTML = value.inventory.devices.map(g => {
    const experiment = currentGpuExperiment(value.experiments, g.index);
    const state = experiment?.state ?? (g.external_process_count ? 'unmanaged' : 'available');
    const p = experiment?.progress;
    const percent = p?.total ? Math.min(100, Math.max(0, 100 * p.completed / p.total)) : 0;
    const name = experiment?.name ?? (g.external_process_count ? 'External workload' : 'Ready for work');
    return `<article class="gpu" aria-label="GPU ${g.index}">
      <div class="gpu-top">
        <div class="gpu-device"><div class="gpu-id">GPU ${g.index}</div><div class="gpu-model">${esc(g.name)}</div></div>
        ${badge(state)}
      </div>
      <div class="gpu-workload">
        <h3 class="gpu-title">${experiment ? `<button type="button" class="gpu-name" data-detail="${esc(experiment.id)}">${esc(name)}</button>` : esc(name)}</h3>
        <p class="gpu-subtitle">${esc(experiment ? groupName(experiment.group_id) : (g.external_process_count ? 'Outside the shared queue' : 'Waiting for an eligible experiment'))}</p>
        ${preview(experiment)}
      </div>
      <div class="gpu-telemetry">
        <div class="progress-label"><span>${esc(p ? progressText(p) : experiment ? 'Waiting for progress' : g.external_process_count ? 'Progress unavailable' : 'No active experiment')}</span><span class="gpu-eta">${experiment ? esc(eta(experiment.eta_seconds)) : ''}</span></div>
        <progress aria-label="GPU ${g.index} experiment progress" value="${percent}" max="100"></progress>
        <dl class="gpu-stats">
          <div><dt>GPU utilization</dt><dd>${number(g.utilization)}<span>%</span></dd></div>
          <div><dt>VRAM</dt><dd>${g.memory_used_mib == null ? '—' : (g.memory_used_mib / 1024).toFixed(1)}<span> / ${g.memory_total_mib == null ? '—' : (g.memory_total_mib / 1024).toFixed(0)} GB</span></dd></div>
        </dl>
        ${experiment ? `<div class="run-foot"><span>Loss ${lossText(p)}</span>
          <button data-detail="${esc(experiment.id)}">${readNote(experiment.id).trim() ? 'Edit note' : '+ Note'} · Details ↗</button></div>` : ''}
      </div>
    </article>`;
  }).join('');
}
function renderGroups(value) {
  byId('group-list').innerHTML = value.groups.map(g => {
    const jobs = value.experiments.filter(e => e.group_id === g.id);
    const states = [...new Set(jobs.map(e => e.state))].map(s => `${jobs.filter(e => e.state === s).length} ${s}`).join(', ');
    return `<article class="group"><div>${esc(g.name)}<p>${esc(states)}${g.paused ? ' / Dispatch paused' : ''}</p>${g.purpose ? `<p class="purpose">${esc(g.purpose)}</p>` : ''}</div></article>`;
  }).join('') || '<p class="muted">No registered experiment groups.</p>';
  const selected = byId('group-filter').value;
  byId('group-filter').innerHTML = '<option value="">All groups</option>' + value.groups.map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('');
  byId('group-filter').value = selected;
  byId('updated').textContent = `Server snapshot ${date(value.as_of)}`;
  renderQueue(); renderDetails();
}
async function refresh() {
  if (!server || pending) return;
  const controller = pending = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  byId('refresh').disabled = true;
  try {
    const response = await fetch(config.servers[server], {cache:'no-store', credentials:'omit', signal:controller.signal});
    if (!response.ok) throw new Error(`Status HTTP ${response.status}`);
    const value = await response.json();
    if (pending !== controller) return;
    if (value.schema_version !== 1 || value.read_only !== true) throw new Error('Unsupported public status schema');
    const stale = renderStatus(value);
    byId('error').hidden = !stale;
    byId('error').textContent = stale ? 'The server snapshot is stale. Values below are not current.' : '';
  } catch {
    if (pending !== controller) return;
    byId('connection').textContent = 'Disconnected';
    byId('connection').style.color = '#e4cb82';
    byId('error').hidden = false;
    byId('error').textContent = 'The live status endpoint is unavailable. Any displayed values are from the last received snapshot.';
  } finally {
    clearTimeout(timeout);
    if (pending === controller) {
      pending = null;
      byId('refresh').disabled = false;
    }
  }
}
byId('group-filter').addEventListener('change', renderQueue);
byId('state-filter').addEventListener('change', renderQueue);
function openDetails(event) {
  const button = event.target.closest('[data-detail]');
  if (!button) return;
  detailId = button.dataset.detail;
  byId('note').value = readNote(detailId);
  byId('saved').textContent = '';
  renderDetails(); byId('details').showModal();
}
byId('experiments').addEventListener('click', openDetails);
byId('gpus').addEventListener('click', openDetails);
byId('close-details').addEventListener('click', () => byId('details').close());
byId('details').addEventListener('close', () => {
  detailId = null;
  if (current) { renderCards(); renderQueue(); }
});
byId('note').addEventListener('input', event => {
  if (!detailId) return;
  try {
    const text = event.target.value;
    if (text) localStorage.setItem(noteKey(detailId), text);
    else localStorage.removeItem(noteKey(detailId));
    byId('saved').textContent = text ? 'Saved in this browser' : 'Note removed';
  } catch { byId('saved').textContent = 'Not saved. Browser storage is unavailable.'; }
});
byId('search').addEventListener('input', renderQueue);
byId('noted').addEventListener('change', renderQueue);
byId('expand').addEventListener('change', event => document.body.classList.toggle('expanded', event.target.checked));
byId('refresh').addEventListener('click', refresh);
document.querySelector('a[href="#groups"]').onclick = () => { byId('groups').open = true; };
function selectServer(id) {
  if (server === id || !Object.hasOwn(config.servers, id) || !config.servers[id]) return;
  pending?.abort();
  pending = null;
  current = detailId = null;
  server = id;
  renderStorage(null);
  const url = new URL(location.href);
  url.searchParams.set('server', id);
  history.replaceState(null, '', url);
  document.querySelectorAll('[data-server]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.server === id)));
  byId('local-view').hidden = Boolean(config.local);
  byId('local-view').href = 'http://127.0.0.1:28767/experiments.html?server=' + id;
  byId('controls').href = 'http://127.0.0.1:' + ({port1020:28765,port1019:28766}[id] || '2'+id.slice(4)) + '/';
  byId('details').close();
  for (const key of ['gpus','group-list','experiments','updated','observed','note','context','detail-body']) byId(key).replaceChildren();
  byId('note').value = '';
  byId('group-filter').innerHTML = '<option value="">All groups</option>';
  for (const key of ['running','queued','completed','failed','gpu','group']) byId(key+'-count').textContent = '—';
  byId('error').hidden = byId('queue-empty').hidden = true;
  byId('connection').textContent = 'Connecting';
  byId('connection').style.color = '';
  refresh();
}
(async () => {
  try {
    const response = await fetch('data/experiment-control/config.json', {cache:'no-store'});
    if (!response.ok) throw new Error('Missing endpoint configuration');
    config = await response.json();
    if (![...document.querySelectorAll('[data-server]')].every(b => config.servers?.[b.dataset.server])) throw new Error('Missing server');
    if (location.hostname === '127.0.0.1' && config.local) byId('scope').textContent = 'LOCAL / READ ONLY';
    byId('transport-note').textContent = config.temporary ? 'Live snapshots use temporary HTTPS endpoints.' : '';
    byId('servers').addEventListener('click', e => selectServer(e.target.closest('button')?.dataset.server));
    if (location.hash === '#groups') byId('groups').open = true;
    const query = new URLSearchParams(location.search).get('server');
    selectServer(Object.hasOwn(config.servers,query) ? query : Object.hasOwn(legacy,query) ? legacy[query] : 'port1019');
    setInterval(refresh, 10000);
  } catch {
    byId('connection').textContent = 'Not connected';
    byId('error').hidden = false;
    byId('error').textContent = 'The status endpoints have not been configured.';
  }
})();
