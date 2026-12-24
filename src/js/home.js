/* Focused Reading Home: level & readiness status, quick level switcher, continue/recommended reading, vocab & actions. */
import { el, clear, toast, escapeHtml, localDate } from './ui.js';
import { t } from './i18n.js';
import { getState, setState } from './store.js';
import { getAllReadings } from './data.js';
import * as progression from './progression.js';
import { navigate } from './router.js';

const {
  LEVELS,
  computeLevelStatus,
  getRecommendedReading,
  recommendedSpeedForLevel,
  setManualLevel
} = progression;

function greetingKey() {
  const h = new Date().getHours();
  if (h < 12) return 'greet.morning';
  if (h < 19) return 'greet.afternoon';
  return 'greet.evening';
}

function typeLabel(type, source) {
  if (source === 'custom') return t('library.typeCustom');
  if (type === 'long_story') return t('library.typeLong');
  if (type === 'article') return t('library.typeArticle');
  return t('library.typeShort');
}

export async function renderHome(_params, view) {
  const targetView = view || document.getElementById('view');
  clear(targetView);

  let allReadings = [];
  try {
    allReadings = await getAllReadings();
  } catch {
    allReadings = [];
  }

  const status = typeof progression.evaluateProgression === 'function'
    ? progression.evaluateProgression(allReadings)
    : computeLevelStatus(getState(), allReadings);
  const state = getState();
  const rec = getRecommendedReading(state, allReadings);
  const effectiveSpeed = state.slowAudio
    ? 0.7
    : (state.readerPrefs && typeof state.readerPrefs.speed === 'number' && state.readerPrefs.speed > 0
      ? state.readerPrefs.speed
      : recommendedSpeedForLevel(status.recommendedLevel));

  const recProgress = rec ? state.readingProgress?.[rec.id] : null;
  const isInProgress = !!(recProgress && !recProgress.completed && ((recProgress.lastSentenceIdx || 0) > 0 || (recProgress.listenedCount || 0) > 0));
  const recSentenceCount = rec?.sentences?.length || 0;
  const recPct = isInProgress && recSentenceCount > 0
    ? Math.min(99, Math.round(((recProgress.lastSentenceIdx || 0) / recSentenceCount) * 100))
    : 0;

  const savedEntries = Object.values(state.savedVocab || {});
  const today = localDate();
  const dueCount = savedEntries.filter((w) => !w.due || w.due <= today).length;
  const completedCount = Object.values(state.readingProgress || {}).filter((p) => p && p.completed).length;

  const root = el(`
    <div>
      <div class="topbar">
        <div>
          <h1 class="topbar__title">${escapeHtml(t(greetingKey()))} 👋</h1>
          <div class="topbar__sub">${escapeHtml(t('home.subtitle'))}</div>
        </div>
        <div class="topbar__pills">
          <span class="stat-pill stat-pill--fire" title="${escapeHtml(t('home.streakDays'))}">🔥 ${state.streak || 0}</span>
          <span class="stat-pill stat-pill--xp">⚡ ${state.xp || 0} XP</span>
        </div>
      </div>

      ${status.readinessPct >= 80 && status.nextLevel && state.levelPinned ? `
        <div class="studio-card" style="border-color:var(--c-primary);background:var(--c-primary-soft);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div style="font-weight:700">🎉 ${escapeHtml(t('home.promoteBanner'))} <strong>${escapeHtml(status.nextLevel)}</strong></div>
          <button type="button" class="btn btn--small" id="home-promote-btn">${escapeHtml(t('home.acceptPromotion'))} ${escapeHtml(status.nextLevel)}</button>
        </div>
      ` : ''}

      <div class="studio-card">
        <div class="row" style="justify-content:space-between;align-items:center">
          <div>
            <div class="muted" style="font-size:var(--fs-xs);font-weight:700;text-transform:uppercase">${escapeHtml(t('home.activeLevel'))}</div>
            <div class="row" style="gap:8px;margin-top:4px;align-items:center">
              <span class="badge pill" data-testid="home-level-badge" style="font-size:0.95rem;padding:5px 14px">${escapeHtml(status.level)}</span>
              <span class="badge" data-testid="home-recommended-level">
                🎯 ${escapeHtml(t('home.recommendedLevel'))}: ${escapeHtml(status.recommendedLevel)} · 🔊 ${effectiveSpeed.toFixed(2).replace(/\.00$/, '.0')}x
              </span>
            </div>
          </div>
          <div class="ring" style="--pct:${status.readinessPct}%" aria-label="${escapeHtml(t('home.readiness'))}">
            <div class="ring__inner" data-testid="home-readiness-pct">${status.readinessPct}%</div>
          </div>
        </div>

        <div class="row" id="home-level-chips" style="margin-top:12px;gap:6px"></div>

        <div style="margin-top:14px">
          <div class="muted" style="font-size:var(--fs-xs);font-weight:700;margin-bottom:6px">${escapeHtml(t('home.readiness'))}</div>
          <div class="memrow">
            <span class="memrow__name">📖 ${escapeHtml(t('home.readingsMetric'))}</span>
            <span class="memrow__track"><span class="memrow__fill" style="width:${Math.min(100, Math.round((status.readingsDone / status.readingsTarget) * 100))}%;background:var(--c-primary)"></span></span>
            <span class="memrow__val">${status.readingsDone}/${status.readingsTarget}</span>
          </div>
          <div class="memrow">
            <span class="memrow__name">🗂️ ${escapeHtml(t('home.vocabMetric'))}</span>
            <span class="memrow__track"><span class="memrow__fill" style="width:${Math.min(100, Math.round((status.vocabMastered / status.vocabTarget) * 100))}%;background:var(--c-indigo)"></span></span>
            <span class="memrow__val">${status.vocabMastered}/${status.vocabTarget}</span>
          </div>
          <div class="memrow">
            <span class="memrow__name">🎧 ${escapeHtml(t('home.practiceMetric'))}</span>
            <span class="memrow__track"><span class="memrow__fill" style="width:${Math.min(100, Math.round((status.practicePassed / status.practiceTarget) * 100))}%;background:var(--c-accent)"></span></span>
            <span class="memrow__val">${status.practicePassed}/${status.practiceTarget}</span>
          </div>
        </div>
      </div>

      ${rec ? `
        <div class="studio-card studio-card--primary card--tap" data-testid="home-continue-card" tabindex="0" role="button">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:8px">
            <span class="badge" style="color:var(--c-primary);background:var(--c-primary-soft);border-color:transparent">
              ${isInProgress ? '▶ ' + escapeHtml(t('home.continueReading')) : '✨ ' + escapeHtml(t('home.recommendedReading'))}
            </span>
            <div class="row" style="gap:6px">
              <span class="badge">${escapeHtml(typeLabel(rec.type, rec.source))}</span>
              <span class="badge pill">${escapeHtml(rec.level)}</span>
            </div>
          </div>
          <div class="row" style="align-items:flex-start;gap:12px;flex-wrap:nowrap">
            <div style="font-size:2rem;line-height:1">${escapeHtml(rec.emoji || '📖')}</div>
            <div style="flex:1;min-width:0">
              <div style="font-weight:800;font-size:1.15rem;line-height:1.25">${escapeHtml(rec.title)}</div>
              ${rec.title_es && rec.title_es !== rec.title ? `<div class="muted" style="font-size:var(--fs-sm);font-weight:600;margin-top:2px">${escapeHtml(rec.title_es)}</div>` : ''}
              ${rec.summary_es ? `<p class="muted" style="font-size:var(--fs-sm);margin:6px 0 0">${escapeHtml(rec.summary_es)}</p>` : ''}
            </div>
          </div>
          ${isInProgress ? `
            <div class="progress" style="margin-top:12px">
              <div class="progress__fill" style="width:${recPct}%"></div>
            </div>
          ` : ''}
          <div class="row" style="justify-content:space-between;align-items:center;margin-top:14px">
            <span class="muted" style="font-size:var(--fs-xs);font-weight:700">⏱ ${rec.minutes || 2} ${escapeHtml(t('common.minutes'))}</span>
            <span class="btn btn--small">${escapeHtml(t('home.openReader'))} →</span>
          </div>
        </div>
      ` : ''}

      <div class="grid grid--2" style="margin-bottom:16px">
        <button type="button" class="btn btn--ghost" id="home-review-btn" style="justify-content:space-between;padding:14px 16px">
          <span>🎧 ${escapeHtml(t('home.reviewVocab'))}</span>
          ${dueCount > 0 ? `<span class="badge pill">${dueCount}</span>` : ''}
        </button>
        <button type="button" class="btn btn--ghost" id="home-placement-btn" style="justify-content:flex-start;padding:14px 16px">
          🎯 ${escapeHtml(t('home.retakePlacement'))}
        </button>
      </div>

      <div class="stats">
        <div class="stat card--tap" id="home-stat-library" role="button" tabindex="0">
          <div class="stat__num">${completedCount}</div>
          <div class="stat__label">📚 ${escapeHtml(t('home.readingsMetric'))}</div>
        </div>
        <div class="stat card--tap" id="home-stat-vocab" role="button" tabindex="0">
          <div class="stat__num">${savedEntries.length}</div>
          <div class="stat__label">🗂️ ${escapeHtml(t('nav.vocab'))}</div>
        </div>
        <div class="stat card--tap" id="home-stat-due" role="button" tabindex="0">
          <div class="stat__num">${dueCount}</div>
          <div class="stat__label">🔁 ${escapeHtml(t('home.vocabDue'))}</div>
        </div>
      </div>
    </div>
  `);

  const chipsWrap = root.querySelector('#home-level-chips');
  LEVELS.forEach((lvl) => {
    const chip = el(`<button type="button" class="level-chip ${status.level === lvl ? 'is-active' : ''}" data-level="${lvl}">${lvl}</button>`);
    chip.onclick = () => {
      setManualLevel(lvl);
      toast(`${t('home.activeLevel')}: ${lvl}`);
      renderHome({}, targetView);
    };
    chipsWrap.appendChild(chip);
  });

  const promoteBtn = root.querySelector('#home-promote-btn');
  if (promoteBtn && status.nextLevel) {
    promoteBtn.onclick = () => {
      setState({
        level: status.nextLevel,
        recommendedLevel: status.nextLevel,
        levelPinned: false,
        levelUpdatedAt: Date.now()
      });
      toast(`${t('home.activeLevel')}: ${status.nextLevel}`);
      renderHome({}, targetView);
    };
  }

  const continueCard = root.querySelector('[data-testid="home-continue-card"]');
  if (continueCard && rec) {
    const openRec = () => navigate(`/read/${encodeURIComponent(rec.id)}`);
    continueCard.onclick = openRec;
    continueCard.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openRec();
      }
    };
  }

  root.querySelector('#home-review-btn').onclick = () => navigate(savedEntries.length > 0 ? '/vocab?review=1' : '/vocab');
  root.querySelector('#home-placement-btn').onclick = () => navigate('/quiz');
  root.querySelector('#home-stat-library').onclick = () => navigate('/library');
  root.querySelector('#home-stat-vocab').onclick = () => navigate('/vocab');
  root.querySelector('#home-stat-due').onclick = () => navigate('/vocab');

  targetView.appendChild(root);
}
