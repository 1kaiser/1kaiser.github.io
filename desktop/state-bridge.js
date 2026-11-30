// desktop/state-bridge.js
// Shared environmental state bus (`DesktopState`), JSURL / URLSearchParams sync
// for external Performative Design tools, and PD.Shape JSON parser.

export const DEFAULT_SITE = Object.freeze({
  lat: 28.5,
  lon: 77.2,
  tz: 5.5,
  doy: 172,
  hour: 10.5,
  year: 2026
});

const STORAGE_KEY = 'desktop3d:state:v1';

function clamp(v, lo, hi, fallback) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function sanitizeSite(raw, base = DEFAULT_SITE) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    lat: clamp(src.lat, -90, 90, base.lat),
    lon: clamp(src.lon, -180, 180, base.lon),
    tz: clamp(src.tz, -12, 14, base.tz),
    doy: Math.round(clamp(src.doy, 1, 365, base.doy)),
    hour: clamp(src.hour, 0, 24, base.hour),
    year: Math.round(clamp(src.year, 1900, 2100, base.year))
  };
}

function readStoredState() {
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeStoredState(site) {
  try {
    window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(site));
  } catch {
    // Ignore storage quota or strict privacy errors.
  }
}

function readUrlSitePatch() {
  try {
    const params = new URLSearchParams(window.location.search);
    const patch = {};
    ['lat', 'lon', 'tz', 'doy', 'hour', 'year'].forEach((k) => {
      if (params.has(k)) {
        const val = parseFloat(params.get(k));
        if (Number.isFinite(val)) patch[k] = val;
      }
    });
    return Object.keys(patch).length ? patch : null;
  } catch {
    return null;
  }
}

class DesktopStateBus extends EventTarget {
  constructor() {
    super();
    const stored = readStoredState();
    const urlPatch = readUrlSitePatch();
    let initial = sanitizeSite(stored || {}, DEFAULT_SITE);
    if (urlPatch) {
      initial = sanitizeSite({ ...initial, ...urlPatch }, initial);
    }
    this._state = initial;
  }

  get() {
    return { ...this._state };
  }

  set(patch) {
    if (!patch || typeof patch !== 'object') return this.get();
    const next = sanitizeSite({ ...this._state, ...patch }, this._state);
    const changed =
      next.lat !== this._state.lat ||
      next.lon !== this._state.lon ||
      next.tz !== this._state.tz ||
      next.doy !== this._state.doy ||
      next.hour !== this._state.hour ||
      next.year !== this._state.year;
    this._state = next;
    writeStoredState(next);
    if (changed) {
      this.dispatchEvent(new CustomEvent('change', { detail: { ...next } }));
    }
    return this.get();
  }

  reset() {
    this._state = { ...DEFAULT_SITE };
    writeStoredState(this._state);
    this.dispatchEvent(new CustomEvent('change', { detail: { ...this._state } }));
    return this.get();
  }

  subscribe(fn) {
    const handler = (ev) => fn(ev.detail);
    this.addEventListener('change', handler);
    return () => this.removeEventListener('change', handler);
  }
}

export const DesktopState = new DesktopStateBus();

export function doyToMonthDay(doy, year = 2026) {
  const clamped = Math.max(1, Math.min(365, Math.round(Number(doy) || 1)));
  const dt = new Date(Date.UTC(year, 0, clamped));
  return {
    monthOfYear: dt.getUTCMonth(), // 0..11
    dayOfMonth: dt.getUTCDate()    // 1..31
  };
}

// Clean-room Sage/JSURL serializer (~(...) objects/arrays, *XX escapes)
function encodeJsUrlString(str) {
  return String(str).replace(/[^\w.-]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code === 32) return '+';
    if (code < 256) return '*' + code.toString(16).toUpperCase().padStart(2, '0');
    return '**' + code.toString(16).toUpperCase().padStart(4, '0');
  });
}

function encodeJsUrlKey(key) {
  return encodeJsUrlString(key);
}

export function toJsUrl(val) {
  if (val === null) return '~null';
  if (val === undefined) return undefined;
  const t = typeof val;
  if (t === 'boolean') return val ? '~true' : '~false';
  if (t === 'number') return '~' + (Number.isFinite(val) ? String(val) : 'null');
  if (t === 'string') return "~'" + encodeJsUrlString(val);
  if (Array.isArray(val)) {
    const items = val.map((item) => {
      const s = toJsUrl(item);
      return s === undefined ? '~null' : s;
    });
    return '~(' + (items.length ? items.join('') : '~') + ')';
  }
  if (t === 'object') {
    const parts = [];
    for (const [k, v] of Object.entries(val)) {
      const encodedVal = toJsUrl(v);
      if (encodedVal === undefined) continue;
      parts.push(encodeJsUrlKey(k) + encodedVal);
    }
    return '~(' + parts.join('~') + ')';
  }
  return undefined;
}

export function buildSyncedToolUrl(tool, site = DesktopState.get()) {
  if (!tool?.url) return '';
  if (!tool.syncMode || tool.syncMode === 'none' || tool.syncMode === 'gen1') {
    return tool.url;
  }
  const md = doyToMonthDay(site.doy, site.year);

  if (tool.syncMode === 'params') {
    try {
      const u = new URL(tool.url);
      u.searchParams.set('lat', String(site.lat));
      u.searchParams.set('lng', String(site.lon));
      u.searchParams.set('tz', String(site.tz));
      return u.toString();
    } catch {
      return tool.url;
    }
  }

  if (tool.syncMode === 'jsurl-flat' && tool.jsurlKey) {
    const payload = {
      latitude: site.lat,
      longitude: site.lon,
      timezone: site.tz,
      clockTime: site.hour,
      dayOfMonth: md.dayOfMonth - 1, // meeting-planner uses 0-indexed dayOfMonth
      monthOfYear: md.monthOfYear,
      year: site.year
    };
    const sep = tool.url.includes('?') ? '&' : '?';
    return `${tool.url}${sep}${encodeURIComponent(tool.jsurlKey)}=${toJsUrl(payload)}`;
  }

  if (tool.syncMode === 'jsurl' && tool.jsurlKey) {
    const loc = {
      latitude: site.lat,
      longitude: site.lon,
      timezone: site.tz
    };
    const dt = {
      clockTime: site.hour,
      dayOfMonth: md.dayOfMonth,
      monthOfYear: md.monthOfYear,
      year: site.year
    };
    // shadows3d requires lowercase 'location' + 'datetime';
    // other Gen-2 tools accept 'location' + 'DateTime'.
    const payload = tool.jsurlLower
      ? { location: loc, datetime: dt }
      : { location: loc, DateTime: dt };
    const sep = tool.url.includes('?') ? '&' : '?';
    return `${tool.url}${sep}${encodeURIComponent(tool.jsurlKey)}=${toJsUrl(payload)}`;
  }

  return tool.url;
}

export function formatMarshJson(site = DesktopState.get()) {
  const md = doyToMonthDay(site.doy, site.year);
  return JSON.stringify(
    {
      latitude: site.lat,
      longitude: site.lon,
      timezone: site.tz,
      localTime: site.hour,
      dayOfMonth: md.dayOfMonth,
      monthOfYear: md.monthOfYear,
      year: site.year
    },
    null,
    2
  );
}

export function parsePdShapeJson(text) {
  let obj;
  try {
    obj = typeof text === 'string' ? JSON.parse(text) : text;
  } catch (err) {
    throw new Error('Clipboard does not contain valid JSON: ' + err.message);
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('Expected a PD.Shape JSON object');
  }
  const verts = Array.isArray(obj.vertices) ? obj.vertices : null;
  const faces = Array.isArray(obj.faces) ? obj.faces : null;
  if (!verts || !verts.length || !faces || !faces.length) {
    throw new Error('JSON must contain non-empty vertices and faces arrays');
  }

  const positions = new Float32Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    if (Array.isArray(v)) {
      positions[i * 3] = Number(v[0]) || 0;
      positions[i * 3 + 1] = Number(v[1]) || 0;
      positions[i * 3 + 2] = Number(v[2]) || 0;
    } else if (v && typeof v === 'object') {
      positions[i * 3] = Number(v.x) || 0;
      positions[i * 3 + 1] = Number(v.y) || 0;
      positions[i * 3 + 2] = Number(v.z) || 0;
    }
  }

  const tris = [];
  for (let f = 0; f < faces.length; f++) {
    const face = faces[f];
    const idx = Array.isArray(face) ? face : (Array.isArray(face?.indices) ? face.indices : null);
    if (!idx || idx.length < 3) continue;
    const i0 = Number(idx[0]);
    for (let k = 1; k + 1 < idx.length; k++) {
      tris.push(i0, Number(idx[k]), Number(idx[k + 1]));
    }
  }
  if (!tris.length) {
    throw new Error('PD.Shape contained no valid triangular/polygonal faces');
  }

  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Imported PD.Shape',
    positions,
    indices: new Uint32Array(tris)
  };
}
