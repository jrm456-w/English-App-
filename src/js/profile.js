/* Profile, CEFR level control, adaptive readiness breakdown, reading/listening stats, badges, cloud sync & settings. */
import { el, clear, toast, escapeHtml } from './ui.js';
import { t, setLang, applyTranslations } from './i18n.js';
import { getState, setState, resetState } from './store.js';
import { getAllReadings } from './data.js';
import { LEVELS, computeLevelStatus, recommendedSpeedForLevel, setManualLevel } from './progression.js';
import { BADGES, badgeName } from './gamification.js';
import { cloudEnabled, getUser, onUser, signIn, signOutCloud } from './cloud.js';
import { navigate } from './router.js';

let authSubAttached = false;

export async function renderProfile(_params, view) {
  const targetView = view || document.getElementById('view');

  let allReadings = [];
  try {
    allReadings = await getAllReadings();
  } catch {
    allReadings = [];
  }

  function render() {
    const s = getState();
    const user = getUser();
    const status = computeLevelStatus(s, allReadings);
    const displayUser = user ? (user.email || user.displayName || 'Google') : t('profile.guest');

    const completedReadings = Object.values(s.readingProgress || {}).filter((p) => p && p.completed).length;
    const savedWords = Object.values(s.savedVocab || {});
    const masteredWords = savedWords.filter((w) => w && (w.mastery === 'mastered' || (w.box || 1) >= 3)).length;

    const ps = s.practiceStats || {};
    const listenAcc = ps.listeningTotal > 0 ? Math.round((ps.listeningCorrect / ps.listeningTotal) * 100) : 0;
    const pronAcc = ps.pronunciationTotal > 0 ? Math.round((ps.pronunciationCorrect / ps.pronunciationTotal) * 100) : 0;

    const effectiveSpeed = s.slowAudio
      ? 0.7
      : (s.readerPrefs && typeof s.readerPrefs.speed === 'number' && s.readerPrefs.speed > 0
        ? s.readerPrefs.speed
        : recommendedSpeedForLevel(status.recommendedLevel));

    clear(targetView);

    const root = el(`
      <div>
        <div class="studio-card">
          <div class="row" style="justify-content:space-between;align-items:center">
            <div>
              <h1 class="topbar__title" style="margin:0">👤 ${escapeHtml(t('profile.title'))}</h1>
              <div class="topbar__sub">${escapeHtml(displayUser)}</div>
            </div>
            <span class="badge pill" style="font-size:0.95rem;padding:5px 14px">${escapeHtml(status.level)}</span>
          </div>
        </div>

        <div class="studio-card">
          <div style="font-weight:800;margin-bottom:4px">${escapeHtml(t('profile.levelTitle'))}</div>
          <p class="muted" style="font-size:var(--fs-sm);margin:0 0 12px">${escapeHtml(t('profile.levelDesc'))}</p>
          <div class="row" id="profile-level-chips" style="gap:8px;margin-bottom:14px"></div>
          <button type="button" class="btn btn--ghost btn--block" id="profile-retake-quiz">🎯 ${escapeHtml(t('profile.retakeQuiz'))}</button>
        </div>

        <div class="studio-card" data-testid="profile-readiness">
          <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:10px">
            <div>
              <div style="font-weight:800">${escapeHtml(t('home.readiness'))}</div>
              <div class="muted" style="font-size:var(--fs-xs);margin-top:2px">
                ${escapeHtml(t('home.recommendedLevel'))}: <strong>${escapeHtml(status.recommendedLevel)}</strong> · 🔊 ${effectiveSpeed.toFixed(2).replace(/\.00$/, '.0')}x
              </div>
            </div>
            <div class="ring" style="--pct:${status.readinessPct}%">
              <div class="ring__inner">${status.readinessPct}%</div>
            </div>
          </div>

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

        <h2 class="h2">${escapeHtml(t('profile.statsTitle'))}</h2>
        <div class="stats">
          <div class="stat">
            <div class="stat__num">${completedReadings}</div>
            <div class="stat__label">📖 ${escapeHtml(t('home.readingsMetric'))}</div>
          </div>
          <div class="stat">
            <div class="stat__num">${savedWords.length}</div>
            <div class="stat__label">🗂️ ${escapeHtml(t('nav.vocab'))} (${masteredWords})</div>
          </div>
          <div class="stat">
            <div class="stat__num">${s.xp || 0}</div>
            <div class="stat__label">⚡ XP · 🔥 ${s.streak || 0}</div>
          </div>
        </div>

        <div class="grid grid--2" style="margin-bottom:16px">
          <div class="stat">
            <div class="stat__num">${ps.listeningSessions ? listenAcc + '%' : '—'}</div>
            <div class="stat__label">🎧 ${escapeHtml(t('practice.listeningTab'))} (${ps.listeningSessions || 0})</div>
          </div>
          <div class="stat">
            <div class="stat__num">${ps.pronunciationSessions ? pronAcc + '%' : '—'}</div>
            <div class="stat__label">🗣️ ${escapeHtml(t('practice.pronunciationTab'))} (${ps.pronunciationSessions || 0})</div>
          </div>
        </div>

        <h2 class="h2">${escapeHtml(t('profile.badgesTitle'))}</h2>
        <div class="grid grid--auto" style="margin-bottom:16px" id="profile-badges"></div>

        <h2 class="h2">${escapeHtml(t('profile.settingsTitle'))}</h2>
        <div class="card">
          <div class="setting-row">
            <span>🌙 ${escapeHtml(t('profile.theme'))}</span>
            <label class="switch">
              <input type="checkbox" id="prof-dark" ${s.theme === 'dark' ? 'checked' : ''} />
              <span class="switch__slider"></span>
            </label>
          </div>
          <div class="setting-row">
            <span>🐢 ${escapeHtml(t('profile.slowAudio'))}</span>
            <label class="switch">
              <input type="checkbox" id="prof-slow" ${s.slowAudio ? 'checked' : ''} />
              <span class="switch__slider"></span>
            </label>
          </div>
          <div class="setting-row">
            <span>🌐 ${escapeHtml(t('profile.language'))}</span>
            <select class="select" id="prof-lang">
              <option value="es" ${s.lang === 'es' ? 'selected' : ''}>Español</option>
              <option value="en" ${s.lang === 'en' ? 'selected' : ''}>English</option>
            </select>
          </div>
        </div>

        <div class="card" id="profile-cloud-card"></div>

        <div class="card">
          <button type="button" class="btn btn--block" id="profile-reset-btn" style="background:var(--c-danger);box-shadow:none">
            ${escapeHtml(t('profile.reset'))}
          </button>
        </div>
      </div>
    `);

    const chipsWrap = root.querySelector('#profile-level-chips');
    LEVELS.forEach((L) => {
      const chip = el(`
        <button type="button" class="level-chip ${s.level === L ? 'is-active' : ''}" data-testid="profile-level-chip" data-level="${L}">
          ${L}
        </button>
      `);
      chip.onclick = () => {
        setManualLevel(L);
        toast(`${t('home.activeLevel')}: ${L}`);
        render();
      };
      chipsWrap.appendChild(chip);
    });

    root.querySelector('#profile-retake-quiz').onclick = () => navigate('/quiz');

    const badgesWrap = root.querySelector('#profile-badges');
    const unlockedSet = new Set(s.badges || []);
    BADGES.forEach((b) => {
      const unlocked = unlockedSet.has(b.id);
      badgesWrap.appendChild(el(`
        <div class="badge-tile ${unlocked ? '' : 'is-locked'}">
          <div class="badge-tile__icon">${b.icon}</div>
          <div class="badge-tile__name">${escapeHtml(badgeName(b))}</div>
        </div>
      `));
    });

    root.querySelector('#prof-dark').onchange = (e) => {
      const th = e.target.checked ? 'dark' : 'light';
      setState({ theme: th });
      document.documentElement.dataset.theme = th;
      const appNode = document.getElementById('app');
      if (appNode) appNode.dataset.theme = th;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', th === 'dark' ? '#0D0F14' : '#0F9D58');
    };

    root.querySelector('#prof-slow').onchange = (e) => {
      setState({ slowAudio: e.target.checked });
      render();
    };

    root.querySelector('#prof-lang').onchange = (e) => {
      setLang(e.target.value);
      render();
    };

    const cloudCard = root.querySelector('#profile-cloud-card');
    cloudCard.appendChild(el(`<strong>☁️ ${escapeHtml(t('auth.account'))}</strong>`));
    if (!cloudEnabled()) {
      cloudCard.appendChild(el(`<p class="muted" style="margin:8px 0 0">${escapeHtml(t('auth.notConfigured'))}</p>`));
    } else if (user) {
      cloudCard.appendChild(el(`<p style="margin:8px 0">${escapeHtml(t('auth.signedInAs'))}<br><strong>${escapeHtml(user.email || user.displayName || 'Google')}</strong></p>`));
      cloudCard.appendChild(el(`<p class="muted" style="margin:0 0 10px">${escapeHtml(t('auth.synced'))}</p>`));
      const signOutBtn = el(`<button type="button" class="btn btn--ghost btn--block">${escapeHtml(t('auth.signOut'))}</button>`);
      signOutBtn.onclick = async () => {
        await signOutCloud();
        location.reload();
      };
      cloudCard.appendChild(signOutBtn);
    } else {
      cloudCard.appendChild(el(`<p class="muted" style="margin:8px 0">${escapeHtml(t('auth.syncDesc'))}</p>`));
      const signInBtn = el(`<button type="button" class="btn btn--block">${escapeHtml(t('auth.signIn'))}</button>`);
      signInBtn.onclick = async () => {
        signInBtn.disabled = true;
        const r = await signIn();
        if (!r.ok && r.reason !== 'unavailable') toast(t('auth.error'));
        signInBtn.disabled = false;
      };
      cloudCard.appendChild(signInBtn);
    }

    root.querySelector('#profile-reset-btn').onclick = () => {
      if (!confirm(t('profile.resetConfirm'))) return;
      resetState();
      document.documentElement.dataset.theme = 'light';
      const appNode = document.getElementById('app');
      if (appNode) appNode.dataset.theme = 'light';
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', '#0F9D58');
      applyTranslations();
      navigate('/quiz');
    };

    targetView.appendChild(root);
  }

  if (!authSubAttached) {
    authSubAttached = true;
    onUser(() => {
      const cur = location.hash.replace(/^#/, '');
      if (cur.startsWith('/profile') || cur.startsWith('/settings') || cur.startsWith('/progress')) {
        render();
      }
    });
  }

  render();
}
