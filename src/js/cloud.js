/* Optional Google (Firebase) auth + Firestore progress sync.
   Loads the Firebase SDK from CDN only when configured. Falls back silently
   to local-only mode when offline or not configured, so the app always works. */
import { firebaseConfig, isFirebaseConfigured, isEmailAllowed } from './firebase-config.js';
import { getState, setState, subscribe, normalizeState } from './store.js';
import { LEVELS } from './progression.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2';

let auth = null, db = null, fns = {};
let currentUser = null;
let ready = false;
const authCbs = new Set();
const deniedCbs = new Set();
let pushTimer = null;

/* Resolves once the first auth state is known (signed in or not). */
let firstAuthResolve;
const firstAuth = new Promise((r) => { firstAuthResolve = r; });
function resolveFirstAuth(v) { if (firstAuthResolve) { firstAuthResolve(v); firstAuthResolve = null; } }

const AUTH_FLAG = 'engflow.authorized';

export function cloudEnabled() { return isFirebaseConfigured(); }
export function getUser() { return currentUser; }
export function onUser(cb) { authCbs.add(cb); cb(currentUser); return () => authCbs.delete(cb); }
/* Notified when a sign-in is rejected because the email isn't allowed. */
export function onAccessDenied(cb) { deniedCbs.add(cb); return () => deniedCbs.delete(cb); }

async function ensureInit() {
  if (ready) return true;
  if (!isFirebaseConfigured()) return false;
  try {
    const appMod = await import(`${SDK}/firebase-app.js`);
    const authMod = await import(`${SDK}/firebase-auth.js`);
    const fsMod = await import(`${SDK}/firebase-firestore.js`);
    const app = appMod.initializeApp(firebaseConfig);
    auth = authMod.getAuth(app);
    db = fsMod.getFirestore(app);
    fns = { ...authMod, ...fsMod };
    // Keep cloud copy updated as the user reads/practices (debounced).
    subscribe(() => schedulePush());
    authMod.onAuthStateChanged(auth, async (user) => {
      // Enforce verified email + allowlist on the client (Firestore rules enforce it on the server).
      if (user && (!user.emailVerified || !isEmailAllowed(user.email))) {
        const email = user.email;
        await signOutCloud();
        deniedCbs.forEach((cb) => cb(email));
        return;
      }
      currentUser = user;
      if (user && user.email) {
        try { localStorage.setItem(AUTH_FLAG, user.email.toLowerCase().trim()); } catch {}
        await pullAndMerge();
      }
      resolveFirstAuth(currentUser);
      authCbs.forEach((cb) => cb(currentUser));
    });
    ready = true;
    return true;
  } catch (e) {
    console.warn('Firebase no disponible (¿sin conexión?):', e.message);
    return false;
  }
}

/* Restore a previous session on boot (no-op if not configured / offline). */
export function autoStart() { ensureInit(); }

/* True if this device has signed in with a currently-allowed account at least once
   (revokes offline access immediately if an email is later removed from allowedEmails). */
export function wasAuthorized() {
  try {
    const savedEmail = localStorage.getItem(AUTH_FLAG);
    return !!savedEmail && isEmailAllowed(savedEmail);
  } catch { return false; }
}

/* Used by the login gate. Waits for the first auth state, with a timeout for
   the offline case where the Firebase SDK cannot be loaded. */
export async function waitForAuth(timeoutMs = 9000) {
  const ok = await ensureInit();
  if (!ok) return { status: 'offline' };
  const r = await Promise.race([
    firstAuth,
    new Promise((res) => setTimeout(() => res('__timeout__'), timeoutMs))
  ]);
  if (r === '__timeout__') return { status: 'timeout' };
  return { status: 'ok', user: r };
}

export async function signIn() {
  if (!(await ensureInit())) return { ok: false, reason: 'unavailable' };
  try {
    const provider = new fns.GoogleAuthProvider();
    try {
      await fns.signInWithPopup(auth, provider);
    } catch {
      // Popups are often blocked on mobile — fall back to redirect.
      await fns.signInWithRedirect(auth, provider);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e.code || e.message };
  }
}

export async function signOutCloud() {
  try { localStorage.removeItem(AUTH_FLAG); } catch {}
  if (!ready || !auth) return;
  try { await fns.signOut(auth); } catch {}
  currentUser = null;
}

function docRef() { return fns.doc(db, 'users', currentUser.uid); }

async function pullAndMerge() {
  try {
    const snap = await fns.getDoc(docRef());
    const remote = snap.exists() ? snap.data() : null;
    setState(mergeStates(getState(), remote));
    await pushCloud();
  } catch (e) { console.warn('cloud pull failed:', e.message); }
}

function schedulePush() {
  if (!ready || !currentUser) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushCloud, 1500);
}

function sanitizeForFirestore(val) {
  if (val === undefined) return undefined;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    return val.map(sanitizeForFirestore).filter((item) => item !== undefined);
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (v === undefined) continue;
    const clean = sanitizeForFirestore(v);
    if (clean !== undefined) out[k] = clean;
  }
  return out;
}

export async function pushCloud() {
  if (!ready || !currentUser) return;
  try {
    const raw = { ...getState(), _updatedAt: Date.now(), _email: currentUser.email || null };
    const cleanData = sanitizeForFirestore(raw);
    await fns.setDoc(docRef(), cleanData);
  } catch (e) { console.warn('cloud push failed:', e.message); }
}

/* Merge local and remote progress so nothing is lost across devices. */
export function mergeStates(localRaw, remoteRaw) {
  if (!remoteRaw) return normalizeState(localRaw);
  const local = normalizeState(localRaw);
  const remote = normalizeState(remoteRaw);

  const maxNum = (a, b) => Math.max(a || 0, b || 0);
  const higherLevel = (a, b) => (LEVELS.indexOf(b) > LEVELS.indexOf(a) ? b : a);
  const unionTrue = (a = {}, b = {}) => ({ ...a, ...b });
  const maxMap = (a = {}, b = {}) => {
    const o = { ...a };
    for (const k in b) o[k] = Math.max(a[k] || 0, b[k] || 0);
    return o;
  };

  // Level + levelPinned + levelUpdatedAt + recommendedLevel
  const lTs = local.levelUpdatedAt || 0;
  const rTs = remote.levelUpdatedAt || 0;
  let level, levelPinned, levelUpdatedAt, recommendedLevel;
  if (rTs > lTs) {
    level = remote.level;
    levelPinned = !!remote.levelPinned;
    levelUpdatedAt = rTs;
    recommendedLevel = levelPinned
      ? (remote.recommendedLevel || level)
      : higherLevel(local.recommendedLevel || level, remote.recommendedLevel || level);
  } else if (lTs > rTs) {
    level = local.level;
    levelPinned = !!local.levelPinned;
    levelUpdatedAt = lTs;
    recommendedLevel = levelPinned
      ? (local.recommendedLevel || level)
      : higherLevel(local.recommendedLevel || level, remote.recommendedLevel || level);
  } else {
    level = higherLevel(local.level, remote.level);
    levelPinned = !!(local.levelPinned || remote.levelPinned);
    levelUpdatedAt = 0;
    recommendedLevel = higherLevel(local.recommendedLevel || level, remote.recommendedLevel || level);
  }

  // placementResult: newer takenAt wins
  const lPlace = local.placementResult;
  const rPlace = remote.placementResult;
  let placementResult = lPlace || rPlace || null;
  if (lPlace && rPlace) {
    placementResult = (rPlace.takenAt || 0) > (lPlace.takenAt || 0) ? rPlace : lPlace;
  }

  // readingProgress
  const mergeReadingProgress = (a = {}, b = {}) => {
    const o = { ...a };
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = a[id];
      const y = b[id];
      if (!x) { o[id] = y; continue; }
      if (!y) { o[id] = x; continue; }
      const mergedItem = {
        ...x,
        ...y,
        completed: !!(x.completed || y.completed),
        lastSentenceIdx: maxNum(x.lastSentenceIdx, y.lastSentenceIdx),
        listenedCount: maxNum(x.listenedCount, y.listenedCount),
        updatedAt: maxNum(x.updatedAt, y.updatedAt)
      };
      if (x.completedAt && y.completedAt) {
        mergedItem.completedAt = Math.min(x.completedAt, y.completedAt);
      } else if (x.completedAt || y.completedAt) {
        mergedItem.completedAt = x.completedAt || y.completedAt;
      } else {
        delete mergedItem.completedAt;
      }
      if (x.quizBestPct != null || y.quizBestPct != null) {
        mergedItem.quizBestPct = Math.max(x.quizBestPct || 0, y.quizBestPct || 0);
      } else {
        delete mergedItem.quizBestPct;
      }
      o[id] = mergedItem;
    }
    return o;
  };

  // savedVocab: higher box / mastery rank, or newer timestamp
  const masteryRank = { new: 1, learning: 2, mastered: 3 };
  const mergeVocab = (a = {}, b = {}) => {
    const o = { ...a };
    for (const [k, y] of Object.entries(b)) {
      const x = o[k];
      if (!x) { o[k] = y; continue; }
      const xRank = masteryRank[x.mastery] || 1;
      const yRank = masteryRank[y.mastery] || 1;
      const xBox = x.box || 1;
      const yBox = y.box || 1;
      if (yBox > xBox || (yBox === xBox && yRank > xRank)) {
        o[k] = { ...x, ...y };
      } else if (yBox === xBox && yRank === xRank) {
        const xTime = x.lastReviewedAt || x.addedAt || 0;
        const yTime = y.lastReviewedAt || y.addedAt || 0;
        if (yTime > xTime) o[k] = { ...x, ...y };
      }
    }
    return o;
  };

  // customTexts: union by id, keeping newer updatedAt
  const mergeCustomTexts = (a = [], b = []) => {
    const map = new Map();
    for (const item of [...a, ...b]) {
      if (!item || !item.id) continue;
      const prev = map.get(item.id);
      if (!prev || (item.updatedAt || item.createdAt || 0) > (prev.updatedAt || prev.createdAt || 0)) {
        map.set(item.id, item);
      }
    }
    return Array.from(map.values()).sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0));
  };

  // practiceStats
  const mergePracticeStats = (a = {}, b = {}) => {
    const byReading = {};
    const aR = a.byReading || {};
    const bR = b.byReading || {};
    for (const id of new Set([...Object.keys(aR), ...Object.keys(bR)])) {
      const x = aR[id] || {};
      const y = bR[id] || {};
      const entry = {};
      if (x.listeningPct != null || y.listeningPct != null) {
        entry.listeningPct = Math.max(x.listeningPct || 0, y.listeningPct || 0);
      }
      if (x.pronunciationPct != null || y.pronunciationPct != null) {
        entry.pronunciationPct = Math.max(x.pronunciationPct || 0, y.pronunciationPct || 0);
      }
      const cAt = maxNum(x.completedAt, y.completedAt);
      if (cAt > 0) entry.completedAt = cAt;
      byReading[id] = entry;
    }
    return {
      listeningSessions: maxNum(a.listeningSessions, b.listeningSessions),
      listeningCorrect: maxNum(a.listeningCorrect, b.listeningCorrect),
      listeningTotal: maxNum(a.listeningTotal, b.listeningTotal),
      pronunciationSessions: maxNum(a.pronunciationSessions, b.pronunciationSessions),
      pronunciationCorrect: maxNum(a.pronunciationCorrect, b.pronunciationCorrect),
      pronunciationTotal: maxNum(a.pronunciationTotal, b.pronunciationTotal),
      byReading
    };
  };

  return {
    ...local,
    onboarded: local.onboarded || remote.onboarded,
    level,
    levelUpdatedAt,
    levelPinned,
    recommendedLevel,
    xp: maxNum(local.xp, remote.xp),
    streak: maxNum(local.streak, remote.streak),
    lastActiveDate: [local.lastActiveDate, remote.lastActiveDate].filter(Boolean).sort().pop() || null,
    badges: Array.from(new Set([...(local.badges || []), ...(remote.badges || [])])),
    xpLog: maxMap(remote.xpLog, local.xpLog),
    placementResult,
    storiesRead: unionTrue(remote.storiesRead, local.storiesRead),
    readingProgress: mergeReadingProgress(local.readingProgress, remote.readingProgress),
    savedVocab: mergeVocab(local.savedVocab, remote.savedVocab),
    customTexts: mergeCustomTexts(local.customTexts, remote.customTexts),
    practiceStats: mergePracticeStats(local.practiceStats, remote.practiceStats),
    readerPrefs: { ...remote.readerPrefs, ...local.readerPrefs }
  };
}
