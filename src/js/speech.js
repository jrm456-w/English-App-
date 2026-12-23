/* Web Speech API + coordinated HTMLAudio playback with mutual cancellation & graceful fallbacks. */
import { getState } from './store.js';

const SPEED_BY_LEVEL = { A1: 0.85, A2: 0.9, B1: 0.95, B2: 1.0, C1: 1.05 };

let activeAudio = null;
let activeTimer = null;
let ttsSeq = 0;

export function ttsSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function sttSupported() {
  return typeof window !== 'undefined' && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
}

/* Effective speech rate: slowAudio (0.7) -> explicit readerPrefs.speed -> adaptive level speed. */
export function currentRate() {
  const s = getState();
  if (s.slowAudio) return 0.7;
  if (s.readerPrefs && typeof s.readerPrefs.speed === 'number' && s.readerPrefs.speed > 0) {
    return s.readerPrefs.speed;
  }
  return SPEED_BY_LEVEL[s.level] || 0.92;
}

let cachedVoice = null;
function pickEnglishVoice() {
  if (!ttsSupported()) return null;
  if (cachedVoice) return cachedVoice;
  const voices = window.speechSynthesis.getVoices();
  const enVoices = voices.filter((v) => /^en([-_]|$)/i.test(v.lang));
  const isUS = (v) => /en[-_]US/i.test(v.lang);
  const isNatural = (v) => /natural|online|neural|google|siri|premium|enhanced/i.test(v.name);
  cachedVoice =
    enVoices.find((v) => isUS(v) && isNatural(v)) ||
    enVoices.find((v) => isNatural(v)) ||
    enVoices.find((v) => isUS(v)) ||
    enVoices[0] ||
    null;
  return cachedVoice;
}

if (ttsSupported()) {
  window.speechSynthesis.onvoiceschanged = () => { cachedVoice = null; pickEnglishVoice(); };
}

export function setActiveAudio(audioEl) {
  activeAudio = audioEl || null;
}

export function cancelAllAudio() {
  ttsSeq += 1;
  if (activeTimer) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (activeAudio) {
    try {
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.pause();
      activeAudio.src = '';
    } catch {}
    activeAudio = null;
  }
  if (ttsSupported()) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
}

/* Speak an English string aloud. Returns true if TTS was available and started. */
export function speak(text, { rate, lang = 'en-US' } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  cancelAllAudio();
  if (!ttsSupported()) return false;
  try {
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = lang;
    u.rate = rate ?? currentRate();
    const v = pickEnglishVoice();
    if (v) u.voice = v;
    window.speechSynthesis.speak(u);
    return true;
  } catch {
    return false;
  }
}

/* Speak, then invoke cb when finished (proportional fallback timeout so long sentences & headless browsers never hang). */
export function speakThen(text, cb, { rate, lang = 'en-US' } = {}) {
  const clean = String(text || '').trim();
  const callback = typeof cb === 'function' ? cb : () => {};
  cancelAllAudio();
  const mySeq = ttsSeq;

  if (!clean || !ttsSupported()) {
    const t = setTimeout(() => {
      if (activeTimer === t) activeTimer = null;
      if (mySeq === ttsSeq) callback();
    }, 200);
    activeTimer = t;
    return () => {
      clearTimeout(t);
      if (activeTimer === t) activeTimer = null;
    };
  }

  let done = false;
  let timer = null;
  let delayTimer = null;
  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    clearTimeout(delayTimer);
    if (activeTimer === timer || activeTimer === delayTimer) activeTimer = null;
    if (mySeq === ttsSeq) callback();
  };

  try {
    const u = new SpeechSynthesisUtterance(clean);
    u.lang = lang;
    u.rate = rate ?? currentRate();
    const v = pickEnglishVoice();
    if (v) u.voice = v;
    u.onend = finish;
    u.onerror = (e) => {
      clearTimeout(timer);
      const errName = e && e.error;
      if (mySeq !== ttsSeq || errName === 'interrupted' || errName === 'canceled') {
        done = true;
        return;
      }
      const simDelay = Math.min(2400, Math.max(850, clean.length * 40));
      delayTimer = setTimeout(finish, simDelay);
      activeTimer = delayTimer;
    };
    const timeoutMs = Math.max(4000, clean.length * 140);
    timer = setTimeout(finish, timeoutMs);
    activeTimer = timer;
    window.speechSynthesis.speak(u);
  } catch {
    const simDelay = Math.min(2400, Math.max(850, clean.length * 40));
    delayTimer = setTimeout(finish, simDelay);
    activeTimer = delayTimer;
  }
  return () => {
    done = true;
    clearTimeout(timer);
    clearTimeout(delayTimer);
    if (activeTimer === timer || activeTimer === delayTimer) activeTimer = null;
  };
}

/* Listen once via SpeechRecognition and resolve with lowercase alternatives. */
export function listenOnce({ lang = 'en-US', timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) return reject(new Error('unsupported'));
    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = false;
    rec.maxAlternatives = 3;
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { rec.stop(); } catch {}
        reject(new Error('timeout'));
      }
    }, timeoutMs);

    rec.onresult = (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const results = Array.from(e.results[0]).map((r) => r.transcript.trim().toLowerCase());
      resolve(results);
    };
    rec.onerror = (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(e.error || 'error'));
      }
    };
    rec.onend = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('no-speech'));
      }
    };
    try {
      rec.start();
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

/* Normalize text for lenient comparison (strip punctuation/case, unify hyphens & apostrophes). */
export function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[-–—/]/g, ' ')
    .replace(/[^a-z0-9\s']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
