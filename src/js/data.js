/* Loads and caches curated readings, custom texts, placement test, and offline lexicon. */
import { getState } from './store.js';

const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'];
const cache = {};
let cachedLibrary = null;

export function levels() {
  return LEVELS.slice();
}

export function getCachedLibrary() {
  return cachedLibrary || [];
}

function normalizeReading(item, source = 'curated') {
  const paragraphs = Array.isArray(item.paragraphs)
    ? item.paragraphs.map((p) => (Array.isArray(p) ? p.map((s) => ({ en: s.en || '', es: s.es || '' })) : []))
    : Array.isArray(item.sentences)
      ? [item.sentences.map((s) => ({ en: s.en || '', es: s.es || '' }))]
      : [];
  const sentences = paragraphs.flat();
  return {
    ...item,
    source,
    type: item.type || 'short_story',
    level: LEVELS.includes(item.level) ? item.level : 'A1',
    emoji: item.emoji || (item.type === 'article' ? '📰' : item.type === 'long_story' ? '📚' : '📖'),
    minutes: item.minutes || Math.max(1, Math.round(sentences.length / 4)),
    paragraphs,
    sentences,
    glossary: Array.isArray(item.glossary) ? item.glossary : [],
    questions: Array.isArray(item.questions) ? item.questions : []
  };
}

export async function loadLibrary() {
  if (cache.library) return cache.library;
  const res = await fetch('./src/data/library.json');
  if (!res.ok) throw new Error('Failed to load library.json');
  const json = await res.json();
  const list = Array.isArray(json) ? json : (json.readings || []);
  cache.library = list.map((item) => normalizeReading(item, 'curated'));
  cachedLibrary = cache.library;
  return cache.library;
}

export async function getAllReadings() {
  const curated = await loadLibrary();
  const customRaw = getState().customTexts || [];
  const custom = customRaw.map((item) => normalizeReading({
    ...item,
    emoji: item.emoji || '📝',
    title_es: item.title_es || item.title,
    summary_es: item.summary_es || '',
    topic: item.topic || 'Texto propio'
  }, 'custom'));
  return [...custom, ...curated];
}

export async function getReading(id) {
  if (!id) return null;
  const all = await getAllReadings();
  return all.find((r) => r.id === id) || null;
}

export async function loadPlacement() {
  if (cache.placement) return cache.placement;
  const res = await fetch('./src/data/placement.json');
  if (!res.ok) throw new Error('Failed to load placement.json');
  const json = await res.json();
  cache.placement = json;
  return json;
}

export async function loadLexicon() {
  if (cache.lexicon) return cache.lexicon;
  const res = await fetch('./src/data/lexicon.json');
  if (!res.ok) throw new Error('Failed to load lexicon.json');
  const json = await res.json();
  cache.lexicon = Array.isArray(json) ? json : (json.words || []);
  return cache.lexicon;
}
