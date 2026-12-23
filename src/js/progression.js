/* Adaptive CEFR progression engine across reading, vocabulary, and listening/pronunciation practice. */
import { getState, setState, update } from './store.js';
import { addXp, awardBadge, touchStreak } from './gamification.js';
import { getCachedLibrary } from './data.js';

export const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1'];

const SPEED_BY_LEVEL = { A1: 0.85, A2: 0.9, B1: 0.95, B2: 1.0, C1: 1.05 };
const READINGS_TARGET = 3;
const VOCAB_TARGET = 8;
const PRACTICE_TARGET = 3;
const ADVANCE_THRESHOLD = 80;

export function nextLevel(level) {
  const idx = LEVELS.indexOf(level);
  return idx >= 0 && idx < LEVELS.length - 1 ? LEVELS[idx + 1] : null;
}

export function recommendedSpeedForLevel(level) {
  return SPEED_BY_LEVEL[level] || 0.95;
}

function gradBadgeFor(level) {
  return { A1: null, A2: 'a2_grad', B1: 'b1_grad', B2: 'b2_grad', C1: 'c1_grad' }[level] || null;
}

function buildReadingLevelMap(state, library) {
  const map = new Map();
  if (Array.isArray(library)) {
    for (const r of library) {
      if (r && r.id) map.set(r.id, r.level || 'A1');
    }
  }
  for (const r of state?.customTexts || []) {
    if (r && r.id && !map.has(r.id)) map.set(r.id, r.level || 'A1');
  }
  return map;
}

export function computeLevelStatus(state = getState(), library = []) {
  const level = LEVELS.includes(state.level) ? state.level : 'A1';
  const curIdx = LEVELS.indexOf(level);
  const lib = Array.isArray(library) && library.length ? library : getCachedLibrary();
  const levelMap = buildReadingLevelMap(state, lib);

  // 1. Readings completed at or above current level (40% weight)
  let readingsDone = 0;
  const progress = state.readingProgress || {};
  for (const [id, rec] of Object.entries(progress)) {
    if (!rec || !rec.completed) continue;
    const rLevel = levelMap.get(id);
    const rIdx = rLevel && LEVELS.includes(rLevel) ? LEVELS.indexOf(rLevel) : 0;
    if (rIdx >= curIdx) readingsDone += 1;
  }
  const readingScore = Math.min(1, readingsDone / READINGS_TARGET);

  // 2. Vocabulary mastered / learning (30% weight)
  let vocabMastered = 0;
  let vocabPoints = 0;
  for (const item of Object.values(state.savedVocab || {})) {
    if (!item) continue;
    const box = Number(item.box) || 1;
    if (item.mastery === 'mastered' || box >= 3) {
      vocabMastered += 1;
      vocabPoints += 1;
    } else if (item.mastery === 'learning' || box === 2) {
      vocabPoints += 0.5;
    } else {
      vocabPoints += 0.25;
    }
  }
  const vocabScore = Math.min(1, vocabPoints / VOCAB_TARGET);

  // 3. Listening & pronunciation practice passed at/above level (30% weight)
  let practicePassed = 0;
  let practiceCredit = 0;
  const byReading = state.practiceStats?.byReading || {};
  for (const [id, stats] of Object.entries(byReading)) {
    if (!stats) continue;
    const rLevel = levelMap.get(id);
    const rIdx = rLevel && LEVELS.includes(rLevel) ? LEVELS.indexOf(rLevel) : 0;
    if (rIdx < curIdx) continue;
    if (typeof stats.listeningPct === 'number') {
      if (stats.listeningPct >= 60) {
        practicePassed += 1;
        practiceCredit += 1;
      } else if (stats.listeningPct > 0) {
        practiceCredit += Math.min(0.5, stats.listeningPct / 100);
      }
    }
    if (typeof stats.pronunciationPct === 'number') {
      if (stats.pronunciationPct >= 60) {
        practicePassed += 1;
        practiceCredit += 1;
      } else if (stats.pronunciationPct > 0) {
        practiceCredit += Math.min(0.5, stats.pronunciationPct / 100);
      }
    }
  }
  const practiceScore = Math.min(1, practiceCredit / PRACTICE_TARGET);

  const readinessPct = Math.round((readingScore * 0.4 + vocabScore * 0.3 + practiceScore * 0.3) * 100);
  const nxt = nextLevel(level);
  let recommendedLevel = LEVELS.includes(state.recommendedLevel) ? state.recommendedLevel : level;
  if (LEVELS.indexOf(recommendedLevel) < curIdx) recommendedLevel = level;
  if (readinessPct >= ADVANCE_THRESHOLD && nxt && LEVELS.indexOf(recommendedLevel) < LEVELS.indexOf(nxt)) {
    recommendedLevel = nxt;
  }

  return {
    level,
    recommendedLevel,
    readinessPct,
    readingsDone,
    readingsTarget: READINGS_TARGET,
    vocabMastered,
    vocabTarget: VOCAB_TARGET,
    practicePassed,
    practiceTarget: PRACTICE_TARGET,
    nextLevel: nxt
  };
}

export function evaluateProgression(library = []) {
  const s = getState();
  const lib = Array.isArray(library) && library.length ? library : getCachedLibrary();
  const status = computeLevelStatus(s, lib);
  const curIdx = LEVELS.indexOf(status.level);
  const recIdx = LEVELS.indexOf(status.recommendedLevel);
  const prevRecIdx = LEVELS.indexOf(s.recommendedLevel || status.level);

  if (lib.length > 0 && status.readinessPct >= ADVANCE_THRESHOLD && status.nextLevel) {
    if (!s.levelPinned) {
      const next = status.nextLevel;
      const badgeId = gradBadgeFor(next);
      setState({
        level: next,
        recommendedLevel: next,
        levelUpdatedAt: Date.now(),
        levelPinned: false
      });
      if (badgeId) awardBadge(badgeId);
      addXp(25);
      return computeLevelStatus(getState(), lib);
    } else if (recIdx > prevRecIdx || recIdx > curIdx) {
      setState({ recommendedLevel: status.recommendedLevel });
    }
  } else if (lib.length > 0 && recIdx > prevRecIdx) {
    setState({ recommendedLevel: status.recommendedLevel });
  }

  return status;
}

export function setManualLevel(level) {
  if (!LEVELS.includes(level)) return getState().level;
  setState({
    level,
    recommendedLevel: level,
    levelUpdatedAt: Date.now(),
    levelPinned: true
  });
  return level;
}

export function recordReadingProgress(readingId, patch = {}) {
  if (!readingId) return;
  update((st) => {
    st.readingProgress = st.readingProgress || {};
    const prev = st.readingProgress[readingId] || {
      completed: false,
      lastSentenceIdx: 0,
      listenedCount: 0
    };
    const next = {
      ...prev,
      ...patch,
      lastSentenceIdx: Math.max(prev.lastSentenceIdx || 0, patch.lastSentenceIdx ?? prev.lastSentenceIdx ?? 0),
      listenedCount: Math.max(prev.listenedCount || 0, patch.listenedCount ?? prev.listenedCount ?? 0),
      completed: !!(prev.completed || patch.completed),
      updatedAt: Date.now()
    };
    if (patch.quizBestPct != null || prev.quizBestPct != null) {
      next.quizBestPct = Math.max(prev.quizBestPct || 0, patch.quizBestPct ?? 0);
    } else {
      delete next.quizBestPct;
    }
    st.readingProgress[readingId] = next;
  });
}

export function markReadingCompleted(readingId, library = []) {
  if (!readingId) return { xpEarned: 0, status: computeLevelStatus(getState(), library) };
  touchStreak();
  const prevDone = !!getState().readingProgress?.[readingId]?.completed;

  update((st) => {
    st.storiesRead = st.storiesRead || {};
    st.storiesRead[readingId] = true;
    st.readingProgress = st.readingProgress || {};
    const prev = st.readingProgress[readingId] || { lastSentenceIdx: 0, listenedCount: 0 };
    st.readingProgress[readingId] = {
      ...prev,
      completed: true,
      completedAt: prev.completedAt || Date.now(),
      updatedAt: Date.now()
    };
  });

  const completedCount = Object.values(getState().readingProgress || {}).filter((p) => p && p.completed).length;
  awardBadge('first_story');
  if (completedCount >= 3) awardBadge('bookworm');
  if (completedCount >= 10) awardBadge('voracious_reader');

  const xpEarned = prevDone ? 0 : 15;
  if (xpEarned > 0) addXp(xpEarned);

  const status = evaluateProgression(library);
  return { xpEarned, status };
}

export function recordPracticeResult(readingId, kind, correct, total, library = []) {
  touchStreak();
  const safeTotal = Math.max(1, Number(total) || 1);
  const safeCorrect = Math.max(0, Math.min(safeTotal, Number(correct) || 0));
  const pct = Math.round((safeCorrect / safeTotal) * 100);

  if (kind === 'comprehension') {
    recordReadingProgress(readingId, { quizBestPct: pct });
    const xpEarned = pct >= 60 ? 10 : 5;
    addXp(xpEarned);
    const status = evaluateProgression(library);
    return { pct, xpEarned, status };
  }

  update((st) => {
    st.practiceStats = st.practiceStats || {
      listeningSessions: 0,
      listeningCorrect: 0,
      listeningTotal: 0,
      pronunciationSessions: 0,
      pronunciationCorrect: 0,
      pronunciationTotal: 0,
      byReading: {}
    };
    st.practiceStats.byReading = st.practiceStats.byReading || {};
    const prevR = st.practiceStats.byReading[readingId] || {};

    if (kind === 'listening') {
      st.practiceStats.listeningSessions += 1;
      st.practiceStats.listeningCorrect += safeCorrect;
      st.practiceStats.listeningTotal += safeTotal;
      st.practiceStats.byReading[readingId] = {
        ...prevR,
        listeningPct: Math.max(prevR.listeningPct || 0, pct),
        completedAt: Date.now()
      };
    } else if (kind === 'pronunciation') {
      st.practiceStats.pronunciationSessions += 1;
      st.practiceStats.pronunciationCorrect += safeCorrect;
      st.practiceStats.pronunciationTotal += safeTotal;
      st.practiceStats.byReading[readingId] = {
        ...prevR,
        pronunciationPct: Math.max(prevR.pronunciationPct || 0, pct),
        completedAt: Date.now()
      };
    }
  });

  if (kind === 'listening' && pct >= 60) awardBadge('sharp_ear');
  if (kind === 'pronunciation' && pct >= 60) awardBadge('clear_voice');

  const xpEarned = pct === 100 ? 15 : pct >= 60 ? 10 : 5;
  addXp(xpEarned);

  const status = evaluateProgression(library);
  return { pct, xpEarned, status };
}

export function getRecommendedReading(state = getState(), allReadings = []) {
  if (!Array.isArray(allReadings) || allReadings.length === 0) return null;
  const progress = state.readingProgress || {};
  const targetLevel = LEVELS.includes(state.recommendedLevel)
    ? state.recommendedLevel
    : (LEVELS.includes(state.level) ? state.level : 'A1');
  const activeLevel = LEVELS.includes(state.level) ? state.level : 'A1';

  // 1. In-progress reading at target level, then any in-progress reading
  const inProgressTarget = allReadings.find((r) => {
    const p = progress[r.id];
    return r.level === targetLevel && p && !p.completed && ((p.lastSentenceIdx || 0) > 0 || (p.listenedCount || 0) > 0);
  });
  if (inProgressTarget) return inProgressTarget;

  const inProgressAny = allReadings.find((r) => {
    const p = progress[r.id];
    return p && !p.completed && ((p.lastSentenceIdx || 0) > 0 || (p.listenedCount || 0) > 0);
  });
  if (inProgressAny) return inProgressAny;

  // 2. Uncompleted reading at recommendedLevel, then activeLevel
  const unreadTarget = allReadings.find((r) => r.level === targetLevel && !progress[r.id]?.completed);
  if (unreadTarget) return unreadTarget;

  const unreadActive = allReadings.find((r) => r.level === activeLevel && !progress[r.id]?.completed);
  if (unreadActive) return unreadActive;

  // 3. Any uncompleted reading closest to targetLevel
  const targetIdx = LEVELS.indexOf(targetLevel);
  const sortedUnread = allReadings
    .filter((r) => !progress[r.id]?.completed)
    .sort((a, b) => Math.abs(LEVELS.indexOf(a.level) - targetIdx) - Math.abs(LEVELS.indexOf(b.level) - targetIdx));
  if (sortedUnread.length > 0) return sortedUnread[0];

  // 4. Fallback to a reading at targetLevel or first reading
  return allReadings.find((r) => r.level === targetLevel) || allReadings[0];
}
