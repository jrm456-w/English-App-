/* Slim XP, streak, and reading/listening milestone badge helper. */
import { getState, update } from './store.js';
import { localDate } from './ui.js';

export const BADGES = [
  { id: 'first_word', icon: '🌱', name_es: 'Primera Palabra', name_en: 'First Word' },
  { id: 'first_story', icon: '📖', name_es: 'Primera Lectura', name_en: 'First Reading' },
  { id: 'bookworm', icon: '📚', name_es: 'Lector Constante', name_en: 'Bookworm' },
  { id: 'voracious_reader', icon: '🏛️', name_es: 'Bibliófilo', name_en: 'Voracious Reader' },
  { id: 'sharp_ear', icon: '🎧', name_es: 'Oído Afinado', name_en: 'Sharp Ear' },
  { id: 'clear_voice', icon: '🎙️', name_es: 'Voz Clara', name_en: 'Clear Voice' },
  { id: 'first_import', icon: '📝', name_es: 'Texto Propio', name_en: 'Own Text' },
  { id: 'streak_3', icon: '🔥', name_es: 'Racha de 3 días', name_en: '3-Day Streak' },
  { id: 'streak_7', icon: '⚡', name_es: 'Racha de 7 días', name_en: '7-Day Streak' },
  { id: 'xp_100', icon: '💯', name_es: '100 XP', name_en: '100 XP' },
  { id: 'xp_500', icon: '🚀', name_es: '500 XP', name_en: '500 XP' },
  { id: 'a2_grad', icon: '🥉', name_es: 'Nivel A2 alcanzado', name_en: 'A2 Reached' },
  { id: 'b1_grad', icon: '🥈', name_es: 'Nivel B1 alcanzado', name_en: 'B1 Reached' },
  { id: 'b2_grad', icon: '🥇', name_es: 'Nivel B2 alcanzado', name_en: 'B2 Reached' },
  { id: 'c1_grad', icon: '🏆', name_es: 'Nivel C1 alcanzado', name_en: 'C1 Reached' }
];

export function badgeName(b) {
  return getState().lang === 'en' ? b.name_en : b.name_es;
}

function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}

let pendingBadgeCb = null;
export function onBadge(cb) {
  pendingBadgeCb = cb;
}

export function awardBadge(id) {
  if (!id) return false;
  const s = getState();
  if ((s.badges || []).includes(id)) return false;
  update((st) => {
    st.badges = st.badges || [];
    if (!st.badges.includes(id)) st.badges.push(id);
  });
  const badge = BADGES.find((b) => b.id === id);
  if (badge && pendingBadgeCb) pendingBadgeCb(badge);
  return true;
}

export function recentBadges(n = 4) {
  const ids = (getState().badges || []).slice(-n).reverse();
  return ids.map((id) => BADGES.find((b) => b.id === id)).filter(Boolean);
}

export function touchStreak() {
  const s = getState();
  const td = localDate();
  if (s.lastActiveDate === td) return s.streak;
  let streak = s.streak || 0;
  if (!s.lastActiveDate) {
    streak = 1;
  } else {
    const gap = daysBetween(s.lastActiveDate, td);
    streak = gap === 1 ? streak + 1 : 1;
  }
  update((st) => {
    st.streak = streak;
    st.lastActiveDate = td;
  });
  if (streak >= 3) awardBadge('streak_3');
  if (streak >= 7) awardBadge('streak_7');
  return streak;
}

export function addXp(amount) {
  const pts = Math.max(0, Number(amount) || 0);
  if (pts <= 0) return getState().xp;
  const td = localDate();
  update((st) => {
    st.xp = (st.xp || 0) + pts;
    st.xpLog = st.xpLog || {};
    st.xpLog[td] = (st.xpLog[td] || 0) + pts;
    const keys = Object.keys(st.xpLog).sort();
    while (keys.length > 60) delete st.xpLog[keys.shift()];
  });
  const xp = getState().xp;
  if (xp >= 100) awardBadge('xp_100');
  if (xp >= 500) awardBadge('xp_500');
  return xp;
}
