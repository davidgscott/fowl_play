// ---------- leaderboard + identity backend (Supabase) ----------
//
// Entirely optional. If no config is baked into the build (or the network is
// down), `leaderboardEnabled` is false and every call no-ops, so the game plays
// exactly as it did before the leaderboard existed — offline-first by design.
//
// Identity model: every player gets an anonymous Supabase auth user on first
// load, so a score can always attach to *someone*. Setting a display name makes
// them a "guest" on the board; linking an email (6-digit OTP) upgrades that same
// anonymous user in place — the user_id never changes, so scores already posted
// under the anon id become the verified player's automatically. That is what lets
// someone claim a great run *after* they die.
//
// The Supabase SDK is imported lazily (dynamic import) so players who never touch
// the leaderboard don't download it.

// Build-time constants (see vite.config.js `define`). Guarded with typeof so the
// module is safe even if the define is somehow absent.
const SUPA_URL = typeof __SUPA_URL__ !== 'undefined' ? __SUPA_URL__ : '';
const SUPA_ANON_KEY = typeof __SUPA_ANON_KEY__ !== 'undefined' ? __SUPA_ANON_KEY__ : '';

export const leaderboardEnabled = !!(SUPA_URL && SUPA_ANON_KEY);

const NAME_KEY = 'fowlplay-name';       // cache the display name for instant UI
const PENDING_KEY = 'fowlplay-pending'; // runs awaiting a name/identity to post under
const MAX_NAME = 24;

// identity is observable: the UI subscribes via onIdentity() and re-renders.
let identity = {
  userId: null,
  displayName: localStorage.getItem(NAME_KEY) || null,
  verified: false,
  ready: false, // true once the anon session + profile have loaded (or failed)
};
const listeners = new Set();
function emit() { for (const fn of listeners) { try { fn(identity); } catch {} } }

export function getIdentity() { return identity; }
export function onIdentity(fn) {
  listeners.add(fn);
  fn(identity);
  return () => listeners.delete(fn);
}

// ---- lazy Supabase client ----
let clientPromise = null;
function getClient() {
  if (!leaderboardEnabled) return Promise.resolve(null);
  if (!clientPromise) {
    clientPromise = import('@supabase/supabase-js')
      .then(({ createClient }) => createClient(SUPA_URL, SUPA_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, storageKey: 'fowlplay-auth' },
      }))
      .catch((e) => { console.warn('[leaderboard] SDK failed to load', e); return null; });
  }
  return clientPromise;
}

// ---- session / profile ----
// Establish (or restore) an anonymous session so every player has a durable id.
export async function ensureSession() {
  const sb = await getClient();
  if (!sb) { identity.ready = true; emit(); return null; }
  try {
    let { data: { session } } = await sb.auth.getSession();
    if (!session) {
      const { data, error } = await sb.auth.signInAnonymously();
      if (error) throw error;
      session = data.session;
    }
    await loadProfile(sb, session.user);
    return session;
  } catch (e) {
    console.warn('[leaderboard] session failed', e);
    identity.ready = true; emit();
    return null;
  }
}

async function loadProfile(sb, user) {
  identity.userId = user.id;
  if (user.email && user.is_anonymous === false) identity.verified = true;
  try {
    const { data } = await sb.from('profiles')
      .select('display_name, verified').eq('id', user.id).maybeSingle();
    if (data) {
      if (data.display_name) {
        identity.displayName = data.display_name;
        localStorage.setItem(NAME_KEY, data.display_name);
      }
      if (data.verified) identity.verified = true;
    }
  } catch { /* profile row may not exist yet — that's fine */ }
  identity.ready = true;
  emit();
}

// ---- display name (guest tier) ----
export async function setDisplayName(name) {
  name = (name || '').trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);
  if (!name) return false;
  identity.displayName = name;
  localStorage.setItem(NAME_KEY, name);
  emit();
  const sb = await getClient();
  if (!sb || !identity.userId) return true; // cached; syncs once online
  try {
    const { error } = await sb.from('profiles').upsert({
      id: identity.userId, display_name: name, updated_at: new Date().toISOString(),
    });
    if (error) throw error;
    await flushPending();
    return true;
  } catch (e) { console.warn('[leaderboard] setDisplayName', e); return false; }
}

// ---- scores ----
// run: { score, wave, allies, duration }
export async function submitScore(run) {
  if (!identity.displayName) { queuePending(run); return false; }
  const sb = await getClient();
  if (!sb || !identity.userId) { queuePending(run); return false; }
  try {
    const { error } = await sb.from('scores').insert(rowFor(run));
    if (error) throw error;
    return true;
  } catch (e) { console.warn('[leaderboard] submitScore', e); queuePending(run); return false; }
}

function rowFor(run) {
  return {
    user_id: identity.userId,
    score: run.score | 0,
    wave: run.wave | 0,
    allies: run.allies | 0,
    duration_s: run.duration | 0,
  };
}

function queuePending(run) {
  try {
    const list = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    list.push({ score: run.score | 0, wave: run.wave | 0, allies: run.allies | 0, duration: run.duration | 0, ts: Date.now() });
    localStorage.setItem(PENDING_KEY, JSON.stringify(list.slice(-20)));
  } catch {}
}

// Post any runs that were queued before an identity existed. Called after a name
// is set or an email is verified — the runs land under the same user_id.
export async function flushPending() {
  const sb = await getClient();
  if (!sb || !identity.userId || !identity.displayName) return;
  let list;
  try { list = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]'); } catch { list = []; }
  if (!list.length) return;
  try {
    const { error } = await sb.from('scores').insert(list.map(rowFor));
    if (error) throw error;
    localStorage.removeItem(PENDING_KEY);
  } catch (e) { console.warn('[leaderboard] flushPending', e); }
}

export function hasPending() {
  try { return JSON.parse(localStorage.getItem(PENDING_KEY) || '[]').length > 0; } catch { return false; }
}

// ---- email verification (upgrades the anon user in place) ----
export async function requestEmailOtp(email) {
  const sb = await getClient();
  if (!sb || !identity.userId) return { ok: false, error: 'Leaderboard offline' };
  try {
    const { error } = await sb.auth.updateUser({ email: (email || '').trim() });
    if (error) throw error;
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message || String(e) }; }
}

export async function verifyEmailOtp(email, code) {
  const sb = await getClient();
  if (!sb) return { ok: false, error: 'Leaderboard offline' };
  try {
    const { error } = await sb.auth.verifyOtp({
      email: (email || '').trim(), token: (code || '').trim(), type: 'email_change',
    });
    if (error) throw error;
    identity.verified = true;
    try {
      await sb.from('profiles').upsert({ id: identity.userId, verified: true, updated_at: new Date().toISOString() });
    } catch {}
    emit();
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message || String(e) }; }
}

// race a promise against a timeout so a dead/hung network never leaves the UI
// stuck (e.g. the leaderboard list spinning on "Loading…" forever)
function withTimeout(promise, ms, fallback) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

// ---- leaderboard read ----
export async function fetchTopScores(limit = 100) {
  const sb = await getClient();
  if (!sb) return [];
  const query = (async () => {
    try {
      const { data, error } = await sb.from('leaderboard')
        .select('display_name, verified, score, wave')
        .order('score', { ascending: false })
        .limit(limit);
      if (error) throw error;
      return data || [];
    } catch (e) { console.warn('[leaderboard] fetchTopScores', e); return []; }
  })();
  return withTimeout(query, 6000, []);
}
