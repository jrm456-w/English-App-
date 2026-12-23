/* Curated & Custom Reading Library with type/level filtering, search, challenge tags, and custom text deletion. */
import { el, clear, toast, escapeHtml } from './ui.js';
import { t } from './i18n.js';
import { getState, update } from './store.js';
import { getAllReadings } from './data.js';
import { LEVELS, computeLevelStatus } from './progression.js';
import { navigate } from './router.js';

function typeLabel(type, source) {
  if (source === 'custom') return t('library.typeCustom');
  if (type === 'long_story') return t('library.typeLong');
  if (type === 'article') return t('library.typeArticle');
  return t('library.typeShort');
}

export async function renderLibrary(_params, view) {
  const targetView = view || document.getElementById('view');
  clear(targetView);

  let allReadings = [];
  try {
    allReadings = await getAllReadings();
  } catch {
    allReadings = [];
  }

  let activeType = 'all';
  let activeLevel = 'all';
  let searchQuery = '';

  const root = el(`
    <div>
      <div class="topbar">
        <div>
          <h1 class="topbar__title">📚 ${escapeHtml(t('library.title'))}</h1>
          <div class="topbar__sub">${escapeHtml(t('library.subtitle'))}</div>
        </div>
        <button type="button" class="btn btn--small" id="library-import-btn">${escapeHtml(t('library.importBtn'))}</button>
      </div>

      <div class="studio-card" style="padding:16px">
        <input type="search" class="input" id="library-search" placeholder="${escapeHtml(t('library.searchPlaceholder'))}" aria-label="${escapeHtml(t('library.searchPlaceholder'))}" style="margin-bottom:12px" />

        <div class="chips" id="lib-type-chips" style="margin-bottom:10px"></div>
        <div class="chips" id="lib-level-chips"></div>
      </div>

      <div id="library-list" class="grid"></div>
    </div>
  `);

  root.querySelector('#library-import-btn').onclick = () => navigate('/import');

  const typeDefs = [
    { key: 'all', label: t('library.typeAll') },
    { key: 'short_story', label: t('library.typeShort') },
    { key: 'long_story', label: t('library.typeLong') },
    { key: 'article', label: t('library.typeArticle') },
    { key: 'custom', label: t('library.typeCustom') }
  ];

  const levelDefs = ['all', ...LEVELS];

  function renderFilterChips(status) {
    const typeWrap = root.querySelector('#lib-type-chips');
    clear(typeWrap);
    typeDefs.forEach((td) => {
      const btn = el(`
        <button type="button" class="level-chip ${activeType === td.key ? 'is-active' : ''}" data-testid="filter-type" data-type="${td.key}">
          ${escapeHtml(td.label)}
        </button>
      `);
      btn.onclick = () => {
        activeType = td.key;
        renderFilterChips(status);
        renderCards();
      };
      typeWrap.appendChild(btn);
    });

    const lvlWrap = root.querySelector('#lib-level-chips');
    clear(lvlWrap);
    levelDefs.forEach((lvl) => {
      const isRec = lvl === status.recommendedLevel;
      const label = lvl === 'all' ? t('library.levelAll') : (isRec ? `${lvl} ★` : lvl);
      const btn = el(`
        <button type="button" class="level-chip ${activeLevel === lvl ? 'is-active' : ''}" data-testid="filter-level" data-level="${lvl}" title="${isRec ? escapeHtml(t('library.recommendedTag')) : ''}">
          ${escapeHtml(label)}
        </button>
      `);
      btn.onclick = () => {
        activeLevel = lvl;
        renderFilterChips(status);
        renderCards();
      };
      lvlWrap.appendChild(btn);
    });
  }

  function renderCards() {
    const state = getState();
    const status = computeLevelStatus(state, allReadings);
    const recIdx = LEVELS.indexOf(status.recommendedLevel);
    const progress = state.readingProgress || {};
    const q = searchQuery.trim().toLowerCase();

    const filtered = allReadings.filter((r) => {
      if (activeType === 'custom' && r.source !== 'custom') return false;
      if (activeType !== 'all' && activeType !== 'custom' && r.type !== activeType) return false;
      if (activeLevel !== 'all' && r.level !== activeLevel) return false;
      if (q) {
        const hay = `${r.title || ''} ${r.title_es || ''} ${r.topic || ''} ${r.summary_es || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const listWrap = root.querySelector('#library-list');
    clear(listWrap);

    if (!filtered.length) {
      listWrap.appendChild(el(`<div class="card center muted">${escapeHtml(t('library.empty'))}</div>`));
      return;
    }

    filtered.forEach((r) => {
      const p = progress[r.id];
      const isDone = !!(p && p.completed);
      const isInProg = !isDone && !!(p && ((p.lastSentenceIdx || 0) > 0 || (p.listenedCount || 0) > 0));
      const isChallenge = LEVELS.indexOf(r.level) > recIdx;
      const isRec = r.level === status.recommendedLevel && !isDone;

      const card = el(`
        <div class="card card--tap" data-testid="library-card" data-id="${escapeHtml(r.id)}" data-type="${escapeHtml(r.type)}" data-level="${escapeHtml(r.level)}" data-source="${escapeHtml(r.source || 'curated')}" tabindex="0" role="button" style="margin-bottom:0">
          <div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:nowrap">
            <div class="row" style="gap:12px;align-items:flex-start;flex-wrap:nowrap;flex:1;min-width:0">
              <div style="font-size:1.85rem;line-height:1;flex-shrink:0">${escapeHtml(r.emoji || '📖')}</div>
              <div style="min-width:0;flex:1">
                <div style="font-weight:800;font-size:1.05rem;line-height:1.25">${escapeHtml(r.title)}</div>
                ${r.title_es && r.title_es !== r.title ? `<div class="muted" style="font-size:var(--fs-sm);font-weight:600;margin-top:2px">${escapeHtml(r.title_es)}</div>` : ''}
                ${r.summary_es ? `<p class="muted" style="font-size:var(--fs-xs);margin:6px 0 0">${escapeHtml(r.summary_es)}</p>` : ''}
              </div>
            </div>
            <div class="row" style="gap:6px;flex-shrink:0">
              <span class="badge pill">${escapeHtml(r.level)}</span>
            </div>
          </div>

          <div class="row" style="justify-content:space-between;align-items:center;margin-top:12px;gap:8px">
            <div class="row" style="gap:6px">
              <span class="badge">${escapeHtml(typeLabel(r.type, r.source))}</span>
              <span class="badge">⏱ ${r.minutes || 2} ${escapeHtml(t('common.minutes'))}</span>
              ${isDone ? `<span class="badge" style="color:var(--c-success);background:rgba(22,163,74,0.12);border-color:transparent">✓ ${escapeHtml(t('library.completedTag'))}</span>` : ''}
              ${isInProg ? `<span class="badge" style="color:var(--c-primary);background:var(--c-primary-soft);border-color:transparent">▶ ${escapeHtml(t('library.inProgressTag'))}</span>` : ''}
              ${isRec ? `<span class="badge" style="color:var(--c-primary);background:var(--c-primary-soft);border-color:transparent">★ ${escapeHtml(t('library.recommendedTag'))}</span>` : ''}
              ${isChallenge ? `<span class="badge" style="color:var(--c-accent);background:var(--c-accent-soft);border-color:transparent">⚡ ${escapeHtml(t('library.challengeTag'))}</span>` : ''}
            </div>
            ${r.source === 'custom' ? `<button type="button" class="btn btn--ghost btn--small lib-del-btn" aria-label="${escapeHtml(t('library.deleteCustom'))}">${escapeHtml(t('common.delete'))}</button>` : ''}
          </div>
        </div>
      `);

      const openReading = () => navigate(`/read/${encodeURIComponent(r.id)}`);
      card.onclick = openReading;
      card.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openReading();
        }
      };

      const delBtn = card.querySelector('.lib-del-btn');
      if (delBtn) {
        delBtn.onclick = async (e) => {
          e.stopPropagation();
          if (!confirm(t('library.deleteConfirm'))) return;
          update((st) => {
            st.customTexts = (st.customTexts || []).filter((c) => c.id !== r.id);
          });
          allReadings = await getAllReadings();
          toast(t('common.delete'));
          renderCards();
        };
      }

      listWrap.appendChild(card);
    });
  }

  const searchInput = root.querySelector('#library-search');
  searchInput.oninput = (e) => {
    searchQuery = e.target.value || '';
    renderCards();
  };

  const status = computeLevelStatus(getState(), allReadings);
  renderFilterChips(status);
  renderCards();

  targetView.appendChild(root);
}
