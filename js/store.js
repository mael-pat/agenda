// Almacenamiento local (IndexedDB) + sincronización con Supabase vía REST.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const DB = 'agenda-noir', ST = 'entries';
let db;
const cache = new Map();           // key -> {key, data, updated_at, deleted, dirty}
const remoteListeners = new Set();
const statusListeners = new Set();
let state = { status: 'local', error: '' };

function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST, { keyPath: 'key' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function init() {
  db = await openDb();
  const all = await new Promise((res, rej) => {
    const t = db.transaction(ST).objectStore(ST).getAll();
    t.onsuccess = () => res(t.result);
    t.onerror = () => rej(t.error);
  });
  for (const r of all) cache.set(r.key, r);
  setStatus(!enabled() ? 'local' : session ? 'ok' : 'off');
  if (enabled() && session) sync();
  setInterval(() => sync(), 60000);
  addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
}

function persist(rec) {
  return new Promise(res => {
    const t = db.transaction(ST, 'readwrite');
    t.objectStore(ST).put(rec);
    t.oncomplete = () => res(true);
    t.onerror = t.onabort = () => res(false);
  });
}

export function get(key, def = null) {
  const r = cache.get(key);
  return (!r || r.deleted) ? def : r.data;
}
export function has(key) { const r = cache.get(key); return !!r && !r.deleted; }
export function list(prefix) {
  return [...cache.values()].filter(r => !r.deleted && r.key.startsWith(prefix));
}
export function put(key, data) {
  const rec = { key, data, updated_at: new Date().toISOString(), deleted: false, dirty: true };
  cache.set(key, rec); scheduleSync();
  return persist(rec);   // se resuelve cuando el dato está escrito en el dispositivo
}
export function remove(key) {
  const rec = { key, data: null, updated_at: new Date().toISOString(), deleted: true, dirty: true };
  cache.set(key, rec); persist(rec); scheduleSync();
}
export function onRemote(fn) { remoteListeners.add(fn); }
export function onStatus(fn) { statusListeners.add(fn); }
export function status() { return state; }
function setStatus(s, error = '') {
  state = { status: s, error, last: localStorage.getItem('agenda.lastSyncAt') };
  statusListeners.forEach(f => f(state));
}

// ---------- copia de seguridad ----------
export function exportJson() {
  const out = [...cache.values()].filter(r => !r.deleted).map(({ key, data, updated_at }) => ({ key, data, updated_at }));
  return JSON.stringify({ app: 'agenda-noir', version: 1, exported: new Date().toISOString(), entries: out });
}
export function importJson(text) {
  const j = JSON.parse(text);
  if (!j || !Array.isArray(j.entries)) throw new Error('El archivo no es una copia de la agenda.');
  for (const e of j.entries) if (e && typeof e.key === 'string') put(e.key, e.data);
  return j.entries.length;
}

// ---------- autenticación ----------
export const enabled = () => !!(SUPABASE_URL && SUPABASE_ANON_KEY);
let session = JSON.parse(localStorage.getItem('agenda.session') || 'null');
export const user = () => session && session.email;

function saveSession(j) {
  session = {
    access_token: j.access_token, refresh_token: j.refresh_token,
    expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600),
    email: (j.user && j.user.email) || (session && session.email),
  };
  localStorage.setItem('agenda.session', JSON.stringify(session));
}
async function authCall(path, body) {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(traducir(j.error_description || j.msg || j.message || j.error || 'Error de conexión'));
  return j;
}
function traducir(m) {
  const t = {
    'Invalid login credentials': 'Correo o contraseña incorrectos.',
    'Email not confirmed': 'Confirma tu correo con el enlace que te enviamos y vuelve a entrar.',
    'User already registered': 'Ese correo ya tiene cuenta: usa «Entrar».',
  };
  return t[m] || m;
}
export async function signIn(email, password) {
  saveSession(await authCall('token?grant_type=password', { email, password }));
  localStorage.removeItem('agenda.lastPull');
  await sync(true);
}
export async function signUp(email, password) {
  const j = await authCall('signup', { email, password });
  if (j.access_token) { saveSession(j); await sync(true); return 'ok'; }
  return 'confirm';
}
export function signOut() {
  session = null;
  localStorage.removeItem('agenda.session');
  localStorage.removeItem('agenda.lastPull');
  setStatus('off');
}
async function ensureToken() {
  if (session.expires_at - 90 > Date.now() / 1000) return;
  try { saveSession(await authCall('token?grant_type=refresh_token', { refresh_token: session.refresh_token })); }
  catch (e) { signOut(); throw new Error('La sesión caducó: vuelve a entrar.'); }
}
function headers(extra = {}) {
  return { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json', ...extra };
}

// ---------- sincronización ----------
let syncing = false, again = false, timer = null;
function scheduleSync() {
  if (!enabled() || !session) return;
  clearTimeout(timer);
  timer = setTimeout(() => sync(), 2500);
}
export async function sync(full = false) {
  if (!enabled() || !session) return;
  if (!navigator.onLine) { setStatus('offline'); return; }
  if (syncing) { again = true; return; }
  syncing = true; setStatus('syncing');
  try {
    await ensureToken();
    // 1) subir cambios locales
    const dirty = [...cache.values()].filter(r => r.dirty);
    for (let i = 0; i < dirty.length; i += 200) {
      const chunk = dirty.slice(i, i + 200);
      const r = await fetch(`${SUPABASE_URL}/rest/v1/entries?on_conflict=user_id,key`, {
        method: 'POST', headers: headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
        body: JSON.stringify(chunk.map(({ key, data, updated_at, deleted }) => ({ key, data, updated_at, deleted }))),
      });
      if (!r.ok) throw new Error('No se pudieron subir los cambios (' + r.status + ').');
      for (const rec of chunk) {
        if (cache.get(rec.key) === rec) { rec.dirty = false; persist(rec); }
      }
    }
    // 2) bajar cambios de otros dispositivos
    let since = full ? '1970-01-01T00:00:00Z' : (localStorage.getItem('agenda.lastPull') || '1970-01-01T00:00:00Z');
    const changed = [];
    for (;;) {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/entries?select=key,data,updated_at,deleted` +
        `&updated_at=gt.${encodeURIComponent(since)}&order=updated_at.asc&limit=1000`, { headers: headers() });
      if (!r.ok) throw new Error('No se pudieron descargar los cambios (' + r.status + ').');
      const rows = await r.json();
      for (const row of rows) {
        const l = cache.get(row.key);
        if (!l || Date.parse(row.updated_at) > Date.parse(l.updated_at)) {
          const rec = { key: row.key, data: row.data, updated_at: row.updated_at, deleted: row.deleted, dirty: false };
          cache.set(row.key, rec); persist(rec); changed.push(row.key);
        }
        since = row.updated_at;
      }
      if (rows.length < 1000) break;
    }
    localStorage.setItem('agenda.lastPull', since);
    localStorage.setItem('agenda.lastSyncAt', new Date().toISOString());
    setStatus('ok');
    if (changed.length) remoteListeners.forEach(f => f(changed));
  } catch (e) {
    setStatus(session ? 'error' : 'off', e.message);
  } finally {
    syncing = false;
    if (again) { again = false; sync(); }
  }
}
