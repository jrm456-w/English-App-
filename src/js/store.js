/* Central state persisted in localStorage with non-destructive migration & quota notifications. */
import { localDate } from './ui.js';

const KEY = 'engflow.state.v1';
const VALID_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'];

export const DEFAULT_STATE = {
  onboarded: false,
  level: 'A1',
  levelUpdatedAt: 0,
  levelPinned: false,
  recommendedLevel: 'A1',
  lang: 'es',
  theme: 'light',
  xp: 0,
  streak: 0,
  lastActiveDate: null,
  badges: [],
  xpLog: {},
  slowAudio: false,
  quizScore: null,
  placementResult: null,
  storiesRead: {},
  readingProgress: {},
  savedVocab: {},
  customTexts: [],
  practiceStats: {
    listeningSessions: 0,
    listeningCorrect: 0,
    listeningTotal: 0,
    pronunciationSessions: 0,
    pronunciationCorrect: 0,
    pronunciationTotal: 0,
    byReading: {}
  },
  readerPrefs: {
    fontSize: 'md',
    fontFamily: 'sans',
    lineHeight: 'relaxed',
    speed: null,
    showTranslations: false
  },
  // Legacy keys retained only for one-time migration from existing Firestore docs:
  srs: {},
  myPhrases: []
};

function cleanToken(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '')
    .replace(/'s$/i, '')
    .trim();
}

export function normalizeState(raw) {
  const base = structuredClone(DEFAULT_STATE);
  const src = raw && typeof raw === 'object' ? raw : {};
  const merged = {
    ...base,
    ...src,
    level: VALID_LEVELS.includes(src.level) ? src.level : base.level,
    recommendedLevel: VALID_LEVELS.includes(src.recommendedLevel)
      ? src.recommendedLevel
      : (VALID_LEVELS.includes(src.level) ? src.level : base.level),
    badges: Array.isArray(src.badges) ? Array.from(new Set(src.badges)) : [],
    xpLog: src.xpLog && typeof src.xpLog === 'object' ? { ...src.xpLog } : {},
    storiesRead: src.storiesRead && typeof src.storiesRead === 'object' ? { ...src.storiesRead } : {},
    readingProgress: src.readingProgress && typeof src.readingProgress === 'object' ? { ...src.readingProgress } : {},
    savedVocab: src.savedVocab && typeof src.savedVocab === 'object' ? { ...src.savedVocab } : {},
    customTexts: Array.isArray(src.customTexts) ? src.customTexts.slice() : [],
    practiceStats: {
      ...base.practiceStats,
      ...(src.practiceStats && typeof src.practiceStats === 'object' ? src.practiceStats : {}),
      byReading: {
        ...(src.practiceStats && src.practiceStats.byReading ? src.practiceStats.byReading : {})
      }
    },
    readerPrefs: {
      ...base.readerPrefs,
      ...(src.readerPrefs && typeof src.readerPrefs === 'object' ? src.readerPrefs : {})
    },
    srs: src.srs && typeof src.srs === 'object' ? { ...src.srs } : {},
    myPhrases: Array.isArray(src.myPhrases) ? src.myPhrases.slice() : []
  };

  // Non-destructive migration of storiesRead -> readingProgress
  for (const [id, done] of Object.entries(merged.storiesRead)) {
    if (done && !merged.readingProgress[id]) {
      merged.readingProgress[id] = {
        completed: true,
        lastSentenceIdx: 0,
        listenedCount: 1,
        updatedAt: Date.now()
      };
    }
  }

  // Non-destructive migration of legacy srs / myPhrases -> savedVocab (when savedVocab is empty)
  if (Object.keys(merged.savedVocab).length === 0) {
    const now = Date.now();
    for (const [key, item] of Object.entries(merged.srs)) {
      if (!item || !item.en) continue;
      const word = cleanToken(item.en);
      if (!word || merged.savedVocab[word]) continue;
      const lvlPrefix = key.includes(':') ? key.split(':')[0].toUpperCase() : merged.level;
      const box = Math.min(5, Math.max(1, Number(item.box) || 1));
      const mastery = box >= 4 ? 'mastered' : box >= 2 ? 'learning' : 'new';
      merged.savedVocab[word] = {
        word,
        lemma: word,
        es: item.es || '',
        ipa: '',
        pos: '',
        defEn: '',
        audioUrl: '',
        level: VALID_LEVELS.includes(lvlPrefix) ? lvlPrefix : merged.level,
        sourceId: '',
        sourceTitle: '',
        box,
        mastery,
        due: item.due || localDate(),
        addedAt: now
      };
    }
    for (const phrase of merged.myPhrases) {
      if (!phrase || !phrase.en) continue;
      const word = cleanToken(phrase.en);
      if (!word || merged.savedVocab[word]) continue;
      const box = Math.min(5, Math.max(1, Number(phrase.box) || 1));
      const mastery = box >= 4 ? 'mastered' : box >= 2 ? 'learning' : 'new';
      merged.savedVocab[word] = {
        word,
        lemma: word,
        es: phrase.es || '',
        ipa: '',
        pos: '',
        defEn: phrase.note || '',
        audioUrl: '',
        level: merged.level,
        sourceId: '',
        sourceTitle: '',
        box,
        mastery,
        due: phrase.due || localDate(),
        addedAt: phrase.createdAt || now
      };
    }
  }

  return merged;
}

let state = load();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    return normalizeState(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

const storageErrorCbs = new Set();
export function onStorageError(cb) {
  storageErrorCbs.add(cb);
  return () => storageErrorCbs.delete(cb);
}

function isQuotaError(err) {
  if (!err) return false;
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014
  );
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch (err) {
    if (isQuotaError(err)) {
      storageErrorCbs.forEach((cb) => {
        try { cb(err); } catch {}
      });
    }
    return false;
  }
}

const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { listeners.forEach((fn) => fn(state)); }

export function getState() { return state; }

export function setState(patch) {
  state = normalizeState({ ...state, ...patch });
  persist();
  emit();
}

export function update(mutator) {
  mutator(state);
  state = normalizeState(state);
  persist();
  emit();
}

export function resetState() {
  state = structuredClone(DEFAULT_STATE);
  persist();
  emit();
}
