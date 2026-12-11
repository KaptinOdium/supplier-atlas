// Coverage describes retrieval, independently of any matching or screening decision.
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Prague', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
});
const labels = {
  ok: 'Checked', saved: 'Saved review', pending: 'Pending', loading: 'Checking…',
  unknown: 'Unresolved', failed: 'Unavailable', stale: 'Out of date',
  partial: 'Partial', backup: 'Backup active', capped: 'At limit', empty: 'No scan'
};
const columns = {sources: 'Source', countries: 'Country', categories: 'Category'};
const gap = row => !['ok','saved','loading'].includes(row.status);
const total = list => list.filter(row => row.status === 'ok').length;
const number = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('en-US') : '—';
const stamp = value => {
  if (!value || !Number.isFinite(Date.parse(value))) return '—';
  return /^\d{4}-\d\d-\d\d$/.test(value) ? value : clock.format(new Date(value));
};

// A scheduled sample can supplement a failed live search. It cannot certify
// a live check, and it may already have expired when a saved scan is opened.
const newsBackups = new Map([
  ['spglobal-public','spglobal-snapshot'],
  ['gdelt-doc','gdelt-snapshot']
]);
function agentCoverage(run, row, now) {
  const failed = row.sources.filter(source => source.status !== 'ok');
  const backups = new Set();
  for (const live of failed) {
    const backupId = newsBackups.get(live.id);
    if (!backupId || live.status !== 'unavailable') continue;
    const archive = row.sources.find(source => source.id === backupId);
    if (!archive || archive.status !== 'ok') continue;
    // Older S&P results predate the explicit pairing field.
    if (archive.backupFor !== live.id && !(live.id === 'spglobal-public' && archive.backupFor === undefined)) continue;
    const age = now - Date.parse(archive.checkedAt);
    if (age >= 0 && age <= 72 * 3600000) backups.add(archive);
  }
  if (!backups.size) return;
  const count = Math.max(run.failureCount || 0, failed.length);
  const complete = backups.size === count;
  const note = (run.summary || row.note || '') + '. Scheduled samples cover ' + backups.size + ' of ' +
    count + ' unavailable ' + (count === 1 ? 'check' : 'checks') + '. Recent headlines may be missing.';
  return {...row, status:complete ? 'backup' : 'partial', note,
    sources:row.sources.map(source => backups.has(source) ? {...source, backup:true} : source)};
}

function gapCounts(label, entries) {
  const parts = [];
  for (const status of ['pending','failed','stale','capped','unknown']) {
    const count = entries.filter(entry => entry.status === status).length;
    if (count) parts.push(number(count) + ' ' + labels[status].toLowerCase());
  }
  return parts.length ? label + ' · ' + parts.join(', ') + '. ' : '';
}

function sourceRow(run, now) {
  const {kind, name, note, state, coverageDetails} = run;
  const row = {kind, name, note, checkedAt: run.checkedAt || run.date,
    count: run.recordCount ?? run.items?.length, sources: run.sources || []};
  if (state !== 'ready') return {...row, status: state === 'unavailable' ? 'failed' : state};
  if (kind === 'register') return {...row, status: 'saved'};
  if (kind === 'agent') {
    row.name = 'Agent scan' + (run.fresh ? ' · New' : ' · Saved');
    if (now - Date.parse(run.checkedAt) > 86400000) {
      return {...row, status: 'stale', note: 'Over 24 hours old. Scan all suppliers to refresh. ' + note};
    }
    if (run.refreshFailed) return {...row, status:'partial'};
    const backup = agentCoverage(run, row, now);
    if (backup) return backup;
  }
  // Older providers express limitations only in their coverage notes.
  const limited = run.partial ?? /unavailable|fallback|partial|snapshot|only the returned sample|footprint requests failed/i.test(note || '');
  const missing = kind === 'tracker' && (!coverageDetails || !coverageDetails.categories?.length ||
    coverageDetails.liveStatus === 'failed' || coverageDetails.countries.some(gap) || coverageDetails.categories.some(gap));
  if (kind === 'tracker' && coverageDetails) {
    const {liveStatus, liveCount, liveUniqueCount = liveCount, uniqueCount, countries, categories} = coverageDetails;
    row.count = uniqueCount;
    const gaps = gapCounts('Supplier countries', countries) + gapCounts('Categories', categories);
    const extra = uniqueCount - liveUniqueCount;
    const worldwide = liveStatus === 'failed' ? 'Worldwide sample unavailable. Showing records from targeted checks.' :
      'Worldwide sample · ' + number(liveUniqueCount) + (liveUniqueCount === 1 ? ' record. ' : ' records. ') +
      'Targeted checks added ' + number(extra) + ' more.';
    row.note = (gaps || (!missing ? 'Country and category checks complete. ' : 'Detailed checks unavailable. ')) +
      worldwide + ' Counts exclude duplicates.';
  }
  const sourceFailed = row.sources.some(s => s.status && s.status !== 'ok');
  return {...row, status: limited || missing || sourceFailed ? 'partial' : 'ok'};
}

export function coverageModel(runs, busy, now = Date.now()) {
  const tracker = runs.find(run => run.kind === 'tracker');
  const info = tracker?.coverageDetails;
  const sources = runs.map(run => sourceRow(run, now));
  const feeds = sources.filter(row => row.kind !== 'register' && row.kind !== 'agent');
  const countries = info?.countries || [], categories = info?.categories || [];
  const ready = runs.some(run => run.state === 'ready');
  const state = busy ? 'loading' : !ready ? 'failed' : sources.some(gap) ? 'partial' : 'ok';
  return {state, sources, feeds, countries, categories, generatedAt: info?.generatedAt, trackerState: tracker?.state};
}

const reasons = {
  capped: 'The provider limited this result. Additional records may exist.',
  failed: 'The most recent request failed. Earlier results may still appear.',
  stale: 'The last successful check is over six hours old.',
  unknown: 'Check the country in your supplier register.',
  pending: 'Waiting for a background check.'
};

export function createCoverageView(document) {
  const get = id => document.getElementById(id);
  const panel = get('coveragePanel'), summary = get('coverageSummary'), state = get('coverageState');
  const search = get('coverageSearch'), onlyGaps = get('coverageGaps'), body = get('coverageRows');
  const tabs = {sources: get('coverageSources'), countries: get('coverageCountries'), categories: get('coverageCategories')};
  const empty = get('coverageEmpty'), note = get('coverageNote'), count = get('coverageCount');
  let model = null, active = 'sources';
  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function renderRow(item) {
    const row = node('tr'), name = node('td'), status = node('td'), checked = node('td',stamp(item.checkedAt));
    row.setAttribute('data-status',item.status);
    row.setAttribute('data-gap',String(gap(item)));
    if (item.code) row.setAttribute('data-code',item.code);
    name.append(node('b',item.name));
    const detail = item.note || item.error || reasons[item.status];
    if (detail) name.append(node('small',detail));
    if (item.sources?.length) {
      const disclosure = node('details'), list = node('ul');
      const failures = item.sources.filter(source => source.status !== 'ok').length;
      disclosure.append(node('summary','Source details (' + item.sources.length + ')' +
        (failures ? ' · ' + failures + ' unavailable' : '')));
      for (const source of [...item.sources].sort((a,b) => Number(a.status === 'ok')-Number(b.status === 'ok'))) {
        const status = source.backup ? 'Scheduled backup' : source.status === 'ok' ? 'Checked' : 'Unavailable';
        const detail = source.status !== 'ok' ? source.detail : source.backup ?
          number(source.retained) + (source.retained === 1 ? ' eligible report' : ' eligible reports') : '';
        list.append(node('li',[source.name,status,stamp(source.checkedAt),detail].filter(Boolean).join(' · ')));
      }
      disclosure.append(list);
      name.append(disclosure);
    }
    if (item.attemptedAt && item.attemptedAt !== item.checkedAt && gap(item)) {
      checked.append(node('small','Last attempt ' + stamp(item.attemptedAt)));
    }
    status.append(node('span',labels[item.status] || 'Unknown','coverage-status'));
    const records = !item.checkedAt && gap(item) ? '—' : number(item.count);
    row.append(name,status,node('td',records),checked);
    body.append(row);
  }
  function displayRows() {
    if (!model) return;
    body.setAttribute('data-view',active);
    const list = model[active], query = search.value.trim().toLowerCase();
    const filtered = list.filter(item => (!onlyGaps.checked || gap(item)) &&
      [item.name,item.code,...(item.sources || []).map(s => s.name)].some(v => String(v || '').toLowerCase().includes(query)));
    body.replaceChildren();
    filtered.sort((a,b) => Number(gap(b))-Number(gap(a)) || (active === 'sources' ? 0 : a.name.localeCompare(b.name)));
    for (const item of filtered) renderRow(item);
    empty.hidden = filtered.length !== 0;
    empty.textContent = filtered.length ? '' : list.length && onlyGaps.checked && !query ? 'No gaps in these checks.' :
      list.length ? 'No checks match these filters.' :
      !model.trackerState ? 'Load suppliers to check incident coverage.' :
      model.trackerState === 'loading' ? 'Loading checks…' : 'No detailed checks available yet.';
    count.textContent = filtered.length + ' of ' + list.length + ' shown';
  }
  function render() {
    if (!model) return;
    for (const [key,button] of Object.entries(tabs)) button.setAttribute('aria-pressed',String(key === active));
    get('coverageColumn').textContent = columns[active];
    search.placeholder = 'Search ' + active;
    note.textContent = active === 'sources'
      ? 'Feed totals exclude agent scans and saved registers. Industry reports and agent scans cover labor actions. All times are local to Prague.'
      : 'Global Incident Tracker checks ' + (active === 'countries' ? 'supplier countries' : 'incident categories worldwide') +
        ' in batches. Counts show records before supplier matching. Checks expire after six hours.' +
        (model.generatedAt ? ' Last update ' + stamp(model.generatedAt) + ' Prague.' : '');
    displayRows();
  }
  for (const [key,button] of Object.entries(tabs)) {
    button.onclick = () => {active = key; search.value = ''; render();};
  }
  search.oninput = displayRows;
  onlyGaps.onchange = displayRows;
  return next => {
    model = next;
    panel.hidden = !next;
    summary.replaceChildren();
    if (!next) {
      panel.open = false;
      active = 'sources';
      search.value = '';
      onlyGaps.checked = false;
      state.textContent = note.textContent = count.textContent = empty.textContent = '';
      state.setAttribute('data-status','');
      body.replaceChildren();
      return;
    }
    state.setAttribute('data-status',model.state);
    state.textContent = {loading:'Checking…',failed:'Unavailable',partial:'Gaps found',ok:'Checks complete'}[model.state];
    for (const key of ['countries','categories','feeds']) {
      const items = model[key], group = node('span');
      const ratio = items.length ? total(items) + '/' + items.length : '—';
      group.append(node('strong',ratio),node('span',' ' + key));
      summary.append(group);
    }
    render();
  };
}
