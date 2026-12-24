/* 4-tier word lookup (reading glossary -> offline lexicon -> bounded cache -> online APIs)
   plus CSP-safe pronunciation audio and savedVocab persistence. */
import { getState, update } from './store.js';
import { loadLexicon, loadLibrary, getCachedLibrary } from './data.js';
import { isOnline } from './net.js';
import { speak, cancelAllAudio, currentRate, setActiveAudio } from './speech.js';
import { awardBadge, addXp } from './gamification.js';
import { evaluateProgression } from './progression.js';
import { localDate } from './ui.js';

const DICT_CACHE_KEY = 'engflow.dictcache.v1';
const MAX_CACHE_ENTRIES = 500;
const API_TIMEOUT_MS = 3500;

let lexiconMapPromise = null;

function getLexiconMap() {
  if (!lexiconMapPromise) {
    lexiconMapPromise = loadLexicon()
      .then((items) => {
        const map = new Map();
        for (const item of items) {
          const k = String(item.en || '').toLowerCase().trim();
          if (k && !map.has(k)) map.set(k, item);
        }
        return map;
      })
      .catch(() => new Map());
  }
  return lexiconMapPromise;
}

function buildStemCandidates(word) {
  const list = [word];
  const push = (w) => {
    if (w && w.length >= 2 && !list.includes(w)) list.push(w);
  };

  if (word.includes('-')) {
    for (const part of word.split('-')) {
      push(part);
    }
  }

  if (word.endsWith('ies') && word.length > 4) push(word.slice(0, -3) + 'y');
  if (word.endsWith('ied') && word.length > 4) push(word.slice(0, -3) + 'y');
  if (word.endsWith('es') && word.length > 3) {
    push(word.slice(0, -2));
    push(word.slice(0, -1));
  }
  if (word.endsWith('s') && word.length > 3 && !word.endsWith('ss')) {
    push(word.slice(0, -1));
  }
  if (word.endsWith('ing') && word.length > 5) {
    const stem = word.slice(0, -3);
    push(stem);
    push(stem + 'e');
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      push(stem.slice(0, -1));
    }
  }
  if (word.endsWith('ed') && word.length > 4) {
    const stem = word.slice(0, -2);
    push(stem);
    push(stem + 'e');
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      push(stem.slice(0, -1));
    }
  }
  if (word.endsWith('ily') && word.length > 5) push(word.slice(0, -3) + 'y');
  if (word.endsWith('ly') && word.length > 4) push(word.slice(0, -2));
  if (word.endsWith('er') && word.length > 4) {
    push(word.slice(0, -2));
    push(word.slice(0, -1));
  }
  if (word.endsWith('est') && word.length > 5) {
    push(word.slice(0, -3));
    push(word.slice(0, -2));
  }

  return list;
}

export function normalizeWordToken(rawToken) {
  const normalized = String(rawToken || '')
    .replace(/[’‘]/g, "'")
    .trim()
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '')
    .replace(/'s$/i, '')
    .replace(/'$/g, '')
    .toLowerCase();

  if (!normalized) return { clean: '', lemmaCandidates: [] };
  return {
    clean: normalized,
    lemmaCandidates: buildStemCandidates(normalized)
  };
}

function readDictCache() {
  try {
    const raw = localStorage.getItem(DICT_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDictCache(cacheObj) {
  try {
    const entries = Object.entries(cacheObj);
    if (entries.length > MAX_CACHE_ENTRIES) {
      entries.sort((a, b) => (a[1]?.cachedAt || 0) - (b[1]?.cachedAt || 0));
      const trimmed = Object.fromEntries(entries.slice(entries.length - MAX_CACHE_ENTRIES));
      localStorage.setItem(DICT_CACHE_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(DICT_CACHE_KEY, JSON.stringify(cacheObj));
  } catch {
    // Ignore storage quota errors in optional dict cache
  }
}

function getFromDictCache(candidates) {
  const cacheObj = readDictCache();
  for (const c of candidates) {
    if (cacheObj[c]) return cacheObj[c];
  }
  return null;
}

function saveToDictCache(key, entry) {
  if (!key) return;
  const cacheObj = readDictCache();
  cacheObj[key] = {
    word: entry.word,
    lemma: entry.lemma,
    ipa: entry.ipa || '',
    pos: entry.pos || '',
    es: entry.es || '',
    defEn: entry.defEn || '',
    exampleEn: entry.exampleEn || '',
    audioUrl: entry.audioUrl || '',
    cachedAt: Date.now()
  };
  writeDictCache(cacheObj);
}

function isAllowedAudioUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (url.startsWith('blob:') || url.startsWith('data:')) return true;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    return (
      u.hostname === 'api.dictionaryapi.dev' ||
      u.hostname === 'wikimedia.org' ||
      u.hostname.endsWith('.wikimedia.org')
    );
  } catch {
    return false;
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = API_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDictionaryApi(candidates) {
  const tries = candidates.slice(0, 2);
  for (const term of tries) {
    const data = await fetchJsonWithTimeout(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(term)}`
    );
    if (!Array.isArray(data) || !data[0]) continue;
    const entry = data[0];
    const phonetics = Array.isArray(entry.phonetics) ? entry.phonetics : [];
    const ipa = entry.phonetic || phonetics.find((p) => p && p.text)?.text || '';
    const audioCandidate = phonetics.find((p) => p && p.audio && isAllowedAudioUrl(p.audio))?.audio || '';
    const meanings = Array.isArray(entry.meanings) ? entry.meanings : [];
    const firstMeaning = meanings[0] || {};
    const firstDef = Array.isArray(firstMeaning.definitions) ? firstMeaning.definitions[0] || {} : {};
    return {
      lemma: entry.word || term,
      ipa,
      pos: firstMeaning.partOfSpeech || '',
      defEn: firstDef.definition || '',
      exampleEn: firstDef.example || '',
      audioUrl: audioCandidate
    };
  }
  return null;
}

async function fetchMyMemoryEs(word) {
  const data = await fetchJsonWithTimeout(
    `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=en|es`
  );
  const translated = data?.responseData?.translatedText;
  if (!translated || typeof translated !== 'string') return '';
  const cleaned = translated.trim();
  if (!cleaned || /^MYMEMORY WARNING/i.test(cleaned)) return '';
  return cleaned;
}

export async function lookupWord(rawWord, opts = {}) {
  const { glossary = [], contextSentence = '' } = opts || {};
  const { clean, lemmaCandidates } = normalizeWordToken(rawWord);

  if (!clean) {
    return {
      word: '',
      lemma: '',
      ipa: '',
      pos: '',
      es: '',
      defEn: '',
      exampleEn: contextSentence || '',
      audioUrl: '',
      source: 'fallback'
    };
  }

  // Tier 1: Active reading glossary
  if (Array.isArray(glossary) && glossary.length > 0) {
    const gMap = new Map();
    for (const g of glossary) {
      if (g && g.en) gMap.set(String(g.en).toLowerCase().trim(), g);
    }
    for (const cand of lemmaCandidates) {
      const hit = gMap.get(cand);
      if (hit) {
        const cached = getFromDictCache([clean, cand]);
        return {
          word: clean,
          lemma: hit.en.toLowerCase().trim(),
          ipa: hit.ipa || cached?.ipa || '',
          pos: cached?.pos || '',
          es: hit.es || cached?.es || '',
          defEn: cached?.defEn || '',
          exampleEn: contextSentence || cached?.exampleEn || '',
          audioUrl: cached?.audioUrl || '',
          source: 'glossary'
        };
      }
    }
  }

  // Tier 2: Local offline lexicon.json
  const lexMap = await getLexiconMap();
  for (const cand of lemmaCandidates) {
    const lexHit = lexMap.get(cand);
    if (lexHit) {
      const cached = getFromDictCache([clean, cand]);
      const result = {
        word: clean,
        lemma: lexHit.en.toLowerCase().trim(),
        ipa: cached?.ipa || '',
        pos: cached?.pos || '',
        es: lexHit.es || '',
        defEn: cached?.defEn || '',
        exampleEn: contextSentence || cached?.exampleEn || '',
        audioUrl: cached?.audioUrl || '',
        source: 'local'
      };
      if (!result.ipa && isOnline()) {
        const onlineDict = await fetchDictionaryApi([clean, result.lemma]);
        if (onlineDict) {
          result.ipa = onlineDict.ipa || '';
          result.pos = onlineDict.pos || '';
          result.defEn = onlineDict.defEn || '';
          result.audioUrl = onlineDict.audioUrl || '';
          if (!result.exampleEn) result.exampleEn = onlineDict.exampleEn || '';
          saveToDictCache(clean, result);
        }
      }
      return result;
    }
  }

  // Tier 3: Bounded localStorage cache
  const cachedHit = getFromDictCache(lemmaCandidates);
  if (cachedHit) {
    return {
      word: clean,
      lemma: cachedHit.lemma || clean,
      ipa: cachedHit.ipa || '',
      pos: cachedHit.pos || '',
      es: cachedHit.es || '',
      defEn: cachedHit.defEn || '',
      exampleEn: contextSentence || cachedHit.exampleEn || '',
      audioUrl: isAllowedAudioUrl(cachedHit.audioUrl) ? cachedHit.audioUrl : '',
      source: 'cache'
    };
  }

  // Tier 4: Online lookup (short-circuit immediately when offline)
  if (isOnline()) {
    const [dictRes, esRes] = await Promise.allSettled([
      fetchDictionaryApi(lemmaCandidates),
      fetchMyMemoryEs(clean)
    ]);
    const dict = dictRes.status === 'fulfilled' ? dictRes.value : null;
    const es = esRes.status === 'fulfilled' ? esRes.value : '';
    if (dict || es) {
      const onlineEntry = {
        word: clean,
        lemma: dict?.lemma || clean,
        ipa: dict?.ipa || '',
        pos: dict?.pos || '',
        es: es || '',
        defEn: dict?.defEn || '',
        exampleEn: contextSentence || dict?.exampleEn || '',
        audioUrl: dict?.audioUrl || '',
        source: 'online'
      };
      saveToDictCache(clean, onlineEntry);
      return onlineEntry;
    }
  }

  // Tier 5: Graceful fallback
  return {
    word: clean,
    lemma: lemmaCandidates[0] || clean,
    ipa: '',
    pos: '',
    es: '',
    defEn: '',
    exampleEn: contextSentence || '',
    audioUrl: '',
    source: 'fallback'
  };
}

export async function playWordAudio(entryOrWord, opts = {}) {
  const slow = !!(opts && opts.slow);
  const word = typeof entryOrWord === 'string'
    ? entryOrWord
    : (entryOrWord?.word || entryOrWord?.en || '');
  const audioUrl = typeof entryOrWord === 'object' && entryOrWord ? (entryOrWord.audioUrl || '') : '';
  const rate = slow ? 0.7 : currentRate();

  cancelAllAudio();

  if (audioUrl && isAllowedAudioUrl(audioUrl) && isOnline()) {
    try {
      const audio = new Audio(audioUrl);
      audio.playbackRate = slow ? 0.75 : 1.0;
      setActiveAudio(audio);
      const played = await new Promise((resolve) => {
        let settled = false;
        const done = (ok) => {
          if (settled) return;
          settled = true;
          resolve(ok);
        };
        audio.onended = () => {
          setActiveAudio(null);
          done(true);
        };
        audio.onerror = () => {
          setActiveAudio(null);
          done(false);
        };
        const p = audio.play();
        if (p && typeof p.then === 'function') {
          p.then(() => done(true)).catch(() => {
            setActiveAudio(null);
            done(false);
          });
        } else {
          done(true);
        }
      });
      if (played) return true;
    } catch {
      setActiveAudio(null);
    }
  }

  return speak(word, { rate });
}

export function saveWordToVocab(entry, readingMeta = {}) {
  const raw = typeof entry === 'string' ? entry : (entry?.word || entry?.en || '');
  const { clean } = normalizeWordToken(raw);
  if (!clean) return null;

  const s = getState();
  const isNew = !(s.savedVocab && s.savedVocab[clean]);
  let saved = null;

  update((st) => {
    st.savedVocab = st.savedVocab || {};
    const prev = st.savedVocab[clean];
    saved = {
      word: clean,
      lemma: entry?.lemma || prev?.lemma || clean,
      es: entry?.es || prev?.es || '',
      ipa: entry?.ipa || prev?.ipa || '',
      pos: entry?.pos || prev?.pos || '',
      defEn: entry?.defEn || prev?.defEn || '',
      audioUrl: entry?.audioUrl || prev?.audioUrl || '',
      level: entry?.level || readingMeta?.level || prev?.level || st.level || 'A1',
      sourceId: readingMeta?.id || prev?.sourceId || '',
      sourceTitle: readingMeta?.title || readingMeta?.title_es || prev?.sourceTitle || '',
      contextEn: readingMeta?.contextEn || entry?.exampleEn || prev?.contextEn || '',
      contextEs: readingMeta?.contextEs || prev?.contextEs || '',
      box: prev?.box || 1,
      mastery: prev?.mastery || 'new',
      due: prev?.due || localDate(),
      addedAt: prev?.addedAt || Date.now()
    };
    if (prev?.lastReviewedAt != null) {
      saved.lastReviewedAt = prev.lastReviewedAt;
    }
    st.savedVocab[clean] = saved;
  });

  awardBadge('first_word');
  if (isNew) addXp(2);
  return saved;
}

export function removeWordFromVocab(cleanWord) {
  const { clean } = normalizeWordToken(cleanWord);
  if (!clean) return;
  update((st) => {
    if (st.savedVocab) delete st.savedVocab[clean];
  });
}

export function setWordMastery(cleanWord, mastery) {
  const { clean } = normalizeWordToken(cleanWord);
  if (!clean) return null;
  const valid = ['new', 'learning', 'mastered'].includes(mastery) ? mastery : 'new';
  const BOX_MAP = { new: 1, learning: 2, mastered: 5 };
  const DAYS_MAP = { 1: 0, 2: 2, 3: 4, 4: 8, 5: 16 };
  const box = BOX_MAP[valid];
  const d = new Date();
  d.setDate(d.getDate() + DAYS_MAP[box]);
  const due = localDate(d);

  let updated = null;
  update((st) => {
    st.savedVocab = st.savedVocab || {};
    const prev = st.savedVocab[clean];
    if (!prev) return;
    updated = {
      ...prev,
      mastery: valid,
      box,
      due,
      lastReviewedAt: Date.now()
    };
    st.savedVocab[clean] = updated;
  });
  if (updated) {
    const cachedLib = getCachedLibrary();
    if (cachedLib.length > 0) {
      evaluateProgression(cachedLib);
    } else {
      loadLibrary().then((lib) => evaluateProgression(lib)).catch(() => {});
    }
  }
  return updated;
}

/* Leitner Spaced Repetition (SRS) review grading. */
export function reviewWordSrs(cleanWord, remembered) {
  const { clean } = normalizeWordToken(cleanWord);
  if (!clean) return null;
  const BOX_DAYS = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 16 };
  let updated = null;
  let nextDays = 1;

  update((st) => {
    st.savedVocab = st.savedVocab || {};
    const prev = st.savedVocab[clean];
    if (!prev) return;
    const prevBox = Math.min(5, Math.max(1, Number(prev.box) || 1));
    const nextBox = remembered ? Math.min(5, prevBox + 1) : 1;
    const mastery = nextBox >= 4 ? 'mastered' : nextBox >= 2 ? 'learning' : 'new';
    nextDays = BOX_DAYS[nextBox] || 1;
    const d = new Date();
    d.setDate(d.getDate() + nextDays);
    updated = {
      ...prev,
      box: nextBox,
      mastery,
      due: localDate(d),
      lastReviewedAt: Date.now()
    };
    st.savedVocab[clean] = updated;
  });

  if (updated) {
    const cachedLib = getCachedLibrary();
    if (cachedLib.length > 0) {
      evaluateProgression(cachedLib);
    } else {
      loadLibrary().then((lib) => evaluateProgression(lib)).catch(() => {});
    }
  }
  return updated ? { item: updated, days: nextDays } : null;
}
