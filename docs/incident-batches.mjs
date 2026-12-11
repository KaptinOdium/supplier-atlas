import {countryName} from './screen-matches.mjs';

// Fixed URLs for every member, before looking at any supplier. Only public
// response data is cached here, never a matched report or a user's geography.
// The provider defaults to 800. The requested page size never limits the merged set.
const pageSize = 2000;
export const hazardSourceURL = 'https://globalincidenttracker.com/api/incidents.php?format=list&days=1&limit=' + pageSize;
export const snapshotURL = 'https://raw.githubusercontent.com/KaptinOdium/supplier-atlas/atlas-incident-data/data/incidents.json';
export const scopeURL = './data/incident-scope.json';
const hour = 3600000;
const feeds = new WeakMap();
const queryKey = (country, type) => country + '/' + type;
const timestamp = (value, now) => typeof value === 'string' && Number.isFinite(Date.parse(value))
  && Date.parse(value) <= now + 300000 ? value : null;

const categoryNames = {
  'air-crash':'Aircraft accidents', 'rail-accident':'Rail accidents', 'road-accident':'Road accidents',
  maritime:'Maritime accidents', 'mine-accident':'Mining accidents', 'industrial-accident':'Industrial accidents',
  'power-outage':'Power outages', 'cyber-attack':'Cyber incidents', 'chemical-spill':'Chemical spills',
  'gas-leak':'Gas leaks', 'building-collapse':'Building collapses', 'bridge-collapse':'Bridge collapses',
  fire:'Fires', flood:'Floods', storm:'Storms', earthquake:'Earthquakes', cyclone:'Cyclones',
  explosion:'Explosions', tornado:'Tornadoes', landslide:'Landslides', wildfire:'Wildfires',
  volcano:'Volcanic activity', tsunami:'Tsunamis'
};

async function read(fetcher, url) {
  const response = await fetcher(url, {method:'GET', credentials:'omit', referrerPolicy:'no-referrer',
    cache:'no-store', signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error('Public feed unavailable.');
  return await response.json();
}

function checkScope(scope) {
  if (!Array.isArray(scope?.countries) || !scope.countries.length ||
      !scope.countries.every(c => typeof c === 'string' && /^[A-Z]{2}$/.test(c)) ||
      !Array.isArray(scope.types) || !scope.types.length ||
      !scope.types.every(t => Object.hasOwn(categoryNames, t))) return null;
  const countries = new Map(), aliases = new Map();
  const names = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames('en',{type:'region'}) : null;
  for (const code of scope.countries) {
    const name = names?.of(code) || code;
    countries.set(code, name);
    aliases.set(countryName(name),code);
  }
  return {countries, aliases, types:new Set(scope.types)};
}

function checkSnapshot(data, now) {
  if (data?.version !== 1 || !timestamp(data.generatedAt, now) || !Array.isArray(data.queries) ||
      !Array.isArray(data.incidents) || data.queries.length > 10000 || data.incidents.length > 75000) return null;
  const records = new Map();
  for (const row of data.incidents) {
    if (!row || !/^[1-9]\d{0,17}$/.test(String(row.id)) || typeof row.title !== 'string' ||
        typeof row.type !== 'string' || typeof row.country !== 'string' || typeof row.source !== 'string' ||
        !/^https:\/\/globalincidenttracker\.com\/incident\/.+/.test(row.permalink) ||
        typeof row.occurred_at !== 'string' || !Number.isFinite(Date.parse(row.occurred_at))) continue;
    records.set(String(row.id),row);
  }
  const queries = new Map(), checked = new Map();
  for (const q of data.queries) {
    if (!q || typeof q.country !== 'string' || typeof q.type !== 'string' ||
        !/^(?:[A-Z]{2})?$/.test(q.country) || !/^[a-z-]{0,60}$/.test(q.type) || !(q.type || q.country)) continue;
    const key = queryKey(q.country, q.type);
    if (queries.has(key)) return null;
    const checkedAt = timestamp(q.checkedAt, now), attemptedAt = timestamp(q.attemptedAt, now);
    const count = Number.isSafeInteger(q.count) && q.count >= 0 ? q.count : null;
    const valid = count !== null && Array.isArray(q.ids) && q.ids.length <= count &&
      q.ids.every(id => {
        const row = records.get(String(id));
        return row && (!q.country || q.country === row.country_code) && (!q.type || q.type === row.type);
      });
    let status = q.status;
    let error = typeof q.error === 'string' ? q.error.slice(0,120) : '';
    if (!valid || !['ok','capped','failed','pending'].includes(status) ||
        (['ok','capped'].includes(status) && (!checkedAt || !attemptedAt))) {
      status = 'failed'; error = 'Incomplete response';
    } else if (status === 'ok' && (count >= pageSize || q.ids.length < count)) {
      status = 'capped';
    }
    queries.set(key,{status,checkedAt,attemptedAt,count:count ?? 0,error});
    if (valid && status !== 'pending' && checkedAt && now - Date.parse(checkedAt) <= 48 * hour) {
      for (const id of q.ids) {
        const previous = checked.get(String(id));
        if (!previous || Date.parse(previous) < Date.parse(checkedAt)) checked.set(String(id),checkedAt);
      }
    }
  }
  return {generatedAt:data.generatedAt,queries,checked,records};
}

async function retrieve(fetcher, now, previous) {
  const [global, catalog, batch] = await Promise.allSettled(
    [hazardSourceURL, scopeURL, snapshotURL].map(url => read(fetcher,url))
  );
  const validScope = checkScope(catalog.value);
  const scope = validScope || previous?.scope;
  const snapshot = checkSnapshot(batch.value, now);
  const old = previous?.snapshot;
  const latest = old && (!snapshot || Date.parse(old.generatedAt) > Date.parse(snapshot.generatedAt)) ? old : snapshot;
  const payload = global.value;
  const ok = Number.isSafeInteger(payload?.count) && Array.isArray(payload.incidents)
    && payload.count >= payload.incidents.length;
  const live = ok ? payload.incidents : [];
  const liveStatus = !ok ? 'failed' : payload.count > live.length || live.length >= pageSize ? 'capped' : 'ok';
  const failure = global.status === 'fulfilled' && !ok ? 'Global Incident Tracker returned an unsupported feed.' :
    'Global Incident Tracker is unavailable.';
  return {scope,snapshot:latest,offline:!snapshot || !validScope,live,liveStatus,failure,time:now};
}

export async function publicFeed(fetcher, now, force) {
  if (!feeds.has(fetcher)) feeds.set(fetcher,{});
  const cache = feeds.get(fetcher);
  if (!cache.pending && (force || !cache.latest || now < cache.latest.time || now - cache.latest.time >= 300000)) {
    cache.pending = retrieve(fetcher, now, cache.latest).then(result => (cache.latest=result))
      .finally(() => { cache.pending=null; });
  }
  return cache.pending || cache.latest;
}

function statusFor(feed, country, type, now) {
  const query = feed.snapshot?.queries.get(queryKey(country,type));
  if (!query) return {status:feed.offline ? 'failed' : 'pending', checkedAt:null,attemptedAt:null,count:0,
    error:feed.offline ? 'Background feed unavailable' : ''};
  const result = {...query};
  if (['ok','capped'].includes(query.status) && now - Date.parse(query.checkedAt) > 6 * hour) {
    result.status='stale';
  }
  if (feed.offline && result.status !== 'failed') {
    result.status='failed'; result.error='Refresh failed. Showing saved records.';
  }
  return result;
}

export function countryKey(value, countryCode, scope) {
  const iso = String(value ?? '').trim().toUpperCase();
  if (scope?.countries.has(iso)) return iso;
  const normalized = countryName(value, countryCode);
  if (!scope) return normalized;
  const code = normalized.toUpperCase();
  if (scope.countries.has(code)) return code;
  return scope.aliases.get(countryName(value)) || normalized;
}

export function combineReports(feed, suppliers, countryCode, now) {
  const {scope,snapshot,live,liveStatus} = feed;
  const countries = new Map();
  for (const {country} of suppliers) {
    const code = countryKey(country,countryCode,scope);
    if (countries.has(code)) continue;
    const name = scope?.countries.get(code);
    countries.set(code, name ? {code,name,...statusFor(feed,code,'',now)} : {
      name:String(country || '').trim() || 'Missing country', code:'', count:0,
      checkedAt:null, attemptedAt:null, status:scope ? 'unknown' : 'failed',
      error:scope ? 'Check the country in the supplier register.' : 'Country list unavailable'
    });
  }
  const categories = [...(scope?.types || Object.keys(categoryNames))].map(code=>({
    code, name:categoryNames[code], ...statusFor(feed,'',code,now)
  }));
  const records = new Map(), times = new Map();
  for (const [id, checkedAt] of snapshot?.checked || []) {
    if (now - Date.parse(checkedAt) > 48 * hour) continue;
    records.set(id,snapshot.records.get(id)); times.set(id,checkedAt);
  }
  const checkedAt = new Date(feed.time).toISOString(), liveIds = new Set();
  for (const item of live) {
    if (!item || item.id == null || typeof item.title !== 'string') continue;
    const id = String(item.id);
    liveIds.add(id);
    records.set(id,item);
    times.set(id,checkedAt);
  }
  const coverageDetails = {countries:[...countries.values()],categories,
    generatedAt:snapshot?.generatedAt || null,uniqueCount:records.size,liveCount:live.length,
    liveUniqueCount:liveIds.size,liveStatus};
  const checks = [...coverageDetails.countries,...categories];
  const partial = feed.offline || !scope || liveStatus==='failed' || checks.some(q=>q.status!=='ok');
  if (liveStatus==='failed' && !records.size && !checks.some(q=>q.status==='ok'||q.status==='capped')) {
    const failure = new Error(feed.failure);
    failure.coverageDetails=coverageDetails;
    throw failure;
  }
  return {records,times,coverageDetails,partial,checkedAt};
}
