// Thin client for the wpgoldmine.io public opportunities API.
// All querying runs server-side on wpgoldmine.io — no local database needed.

const DEFAULT_BASE = process.env.WPGOLDMINE_API_BASE || 'https://wpgoldmine.io';

const OFFICIAL_ORIGIN = 'https://wpgoldmine.io';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Decides whether the account key may go to this address. Other hosts have to be named in
// an environment variable and not in an option, because options are what a script builds
// from outside text. `fetch` drops the key itself when a redirect leaves the origin.
export function keyDecision(url, allowedHosts = process.env.WPGOLDMINE_KEY_HOSTS || '') {
  const { origin, protocol, host, hostname } = new URL(url);
  if (origin === OFFICIAL_ORIGIN) return { send: true };
  if (protocol !== 'https:' && !(protocol === 'http:' && LOCAL_HOSTS.has(hostname))) {
    return { send: false, reason: `${host} is not using https` };
  }
  const allowed = allowedHosts.split(/[\s,]+/).filter(Boolean).map((h) => h.toLowerCase());
  return allowed.includes(host)
    ? { send: true }
    : { send: false, reason: `${host} is not wpgoldmine.io. To allow it, set WPGOLDMINE_KEY_HOSTS=${host}` };
}

async function getJson(path, { base = DEFAULT_BASE, timeoutMs = 30_000 } = {}) {
  const url = `${base}/api/v1${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { Accept: 'application/json' };
    if (process.env.WPGOLDMINE_API_KEY) {
      const { send, reason } = keyDecision(url);
      if (send) headers.Authorization = `Bearer ${process.env.WPGOLDMINE_API_KEY}`;
      else console.error(`Warning: WPGOLDMINE_API_KEY was not sent, because ${reason}.`);
    }
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
    });

    if (res.status === 429 || res.status === 503) {
      const retry = res.headers.get('retry-after') || '20';
      throw new Error(`API busy (HTTP ${res.status}). Retry after ${retry}s.`);
    }
    if (res.status === 404) {
      let detail = '';
      try {
        detail = (await res.json())?.message || '';
      } catch {
        /* ignore */
      }
      throw new Error(detail || 'Not found (HTTP 404).');
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.json())?.message || '';
      } catch {
        /* ignore */
      }
      throw new Error(`Request failed (HTTP ${res.status}). ${detail}`.trim());
    }

    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function toQuery(params) {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    usp.set(key, String(value));
  }
  const qs = usp.toString();
  return qs ? `?${qs}` : '';
}

export function listPresets(opts = {}) {
  return getJson('/presets', opts);
}

export function findOpportunities(params = {}, opts = {}) {
  return getJson(`/opportunities${toQuery(params)}`, opts);
}

export function getPlugin(slug, opts = {}) {
  return getJson(`/plugin/${encodeURIComponent(slug)}`, opts);
}
