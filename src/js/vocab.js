/* Vocabulary Hub: Saved Words from readings, mastery cycling, inline listening+recall review,
   and Dictionary lookup (offline lexicon + online enrichment). */
import { el, clear, toast, escapeHtml, shuffle, localDate } from './ui.js';
import { t } from './i18n.js';
import { getState } from './store.js';
import { loadLexicon, loadLibrary } from './data.js';
import {
  lookupWord,
  playWordAudio,
  saveWordToVocab,
  removeWordFromVocab,
  setWordMastery,
  reviewWordSrs
} from './dictionaryService.js';
import { addXp, touchStreak } from './gamification.js';
import { speak, cancelAllAudio } from './speech.js';

function masteryLabel(m) {
  if (m === 'mastered') return t('inspector.masteryMastered');
  if (m === 'learning') return t('inspector.masteryLearning');
  return t('inspector.masteryNew');
}

function nextMasteryState(m) {
  if (m === 'new') return 'learning';
  if (m === 'learning') return 'mastered';
  return 'new';
}

export async function renderVocab(params, view) {
  cancelAllAudio();
  clear(view);

  const startTab = params?.tab === 'dict' || location.hash.startsWith('#/dictionary') ? 'dict' : 'saved';
  let activeTab = startTab;
  let masteryFilter = 'all'; // 'all' | 'new' | 'learning' | 'mastered'
  let savedQuery = '';
  let dictQuery = '';
  let dictResult = null;
  let inReview = !!(params?.review || location.hash.includes('review=1'));

  const [lexicon] = await Promise.all([
    loadLexicon().catch(() => []),
    loadLibrary().catch(() => [])
  ]);

  function render() {
    clear(view);

    const header = el(`
      <div class="topbar">
        <div>
          <h1 class="topbar__title">${t('vocab.title')}</h1>
          <div class="topbar__sub">${t('vocab.subtitle')}</div>
        </div>
      </div>`);
    view.appendChild(header);

    const tabs = el(`
      <div class="seg-tabs" role="tablist">
        <button type="button" class="seg-tab ${activeTab === 'saved' ? 'is-active' : ''}"
          data-testid="vocab-tab-saved" role="tab" aria-selected="${activeTab === 'saved'}">
          ${t('vocab.tabSaved')}
        </button>
        <button type="button" class="seg-tab ${activeTab === 'dict' ? 'is-active' : ''}"
          data-testid="vocab-tab-dict" role="tab" aria-selected="${activeTab === 'dict'}">
          ${t('vocab.tabDict')}
        </button>
      </div>`);

    tabs.querySelector('[data-testid="vocab-tab-saved"]').onclick = () => {
      activeTab = 'saved';
      inReview = false;
      cancelAllAudio();
      render();
    };
    tabs.querySelector('[data-testid="vocab-tab-dict"]').onclick = () => {
      activeTab = 'dict';
      inReview = false;
      cancelAllAudio();
      render();
    };
    view.appendChild(tabs);

    const body = el('<div id="vocab-body"></div>');
    view.appendChild(body);

    if (activeTab === 'saved') {
      if (inReview) renderReviewSession(body);
      else renderSavedTab(body);
    } else {
      renderDictTab(body);
    }
  }

  function renderSavedTab(body) {
    const s = getState();
    const allSaved = Object.values(s.savedVocab || {}).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

    const counts = {
      all: allSaved.length,
      new: allSaved.filter((w) => (w.mastery || 'new') === 'new').length,
      learning: allSaved.filter((w) => w.mastery === 'learning').length,
      mastered: allSaved.filter((w) => w.mastery === 'mastered').length
    };

    const controls = el(`
      <div class="studio-card">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:12px">
          <div class="row" style="gap:6px" id="vocab-filters"></div>
          <button type="button" class="btn btn--small" id="vocab-review-btn" ${allSaved.length === 0 ? 'disabled' : ''}>
            🎧 ${t('vocab.reviewBtn')}
          </button>
        </div>
        <input type="search" class="input" id="vocab-saved-search" value="${escapeHtml(savedQuery)}"
          placeholder="${escapeHtml(t('library.searchPlaceholder'))}" />
      </div>`);

    const filtersWrap = controls.querySelector('#vocab-filters');
    [
      { id: 'all', label: t('vocab.filterAll') },
      { id: 'new', label: t('vocab.filterNew') },
      { id: 'learning', label: t('vocab.filterLearning') },
      { id: 'mastered', label: t('vocab.filterMastered') }
    ].forEach((f) => {
      const chip = el(`
        <button type="button" class="level-chip ${masteryFilter === f.id ? 'is-active' : ''}">
          ${escapeHtml(f.label)} (${counts[f.id]})
        </button>`);
      chip.onclick = () => {
        masteryFilter = f.id;
        renderSavedList();
        filtersWrap.querySelectorAll('.level-chip').forEach((b, i) => {
          const ids = ['all', 'new', 'learning', 'mastered'];
          b.classList.toggle('is-active', ids[i] === masteryFilter);
        });
      };
      filtersWrap.appendChild(chip);
    });

    controls.querySelector('#vocab-review-btn').onclick = () => {
      if (allSaved.length === 0) return;
      inReview = true;
      render();
    };

    const listEl = el('<div id="vocab-saved-list"></div>');

    function renderSavedList() {
      clear(listEl);
      const q = savedQuery.trim().toLowerCase();
      const filtered = Object.values(getState().savedVocab || {})
        .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
        .filter((item) => {
          if (masteryFilter !== 'all' && (item.mastery || 'new') !== masteryFilter) return false;
          if (q) {
            const hay = `${item.word} ${item.es || ''} ${item.defEn || ''} ${item.sourceTitle || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

      if (filtered.length === 0) {
        listEl.appendChild(el(`<div class="card muted center">${escapeHtml(t('vocab.empty'))}</div>`));
        return;
      }

      filtered.forEach((item) => {
        const m = item.mastery || 'new';
        const card = el(`
          <div class="card vocab-card" data-testid="vocab-item" data-word="${escapeHtml(item.word)}">
            <div class="vocab-card__top">
              <div style="min-width:0;flex:1">
                <div class="row" style="gap:8px;align-items:baseline">
                  <strong class="vocab-card__word">${escapeHtml(item.word)}</strong>
                  ${item.ipa ? `<span class="muted" style="font-size:0.9rem">${escapeHtml(item.ipa)}</span>` : ''}
                  ${item.pos ? `<span class="badge">${escapeHtml(item.pos)}</span>` : ''}
                  ${item.level ? `<span class="badge">${escapeHtml(item.level)}</span>` : ''}
                </div>
                <div class="vocab-card__meaning">
                  ${item.es ? `<span>${escapeHtml(item.es)}</span>` : `<span class="muted">—</span>`}
                </div>
                ${item.defEn ? `<div class="muted" style="font-size:0.85rem;margin-top:4px">${escapeHtml(item.defEn)}</div>` : ''}
                ${item.contextEn ? `<div class="vocab-context">“${escapeHtml(item.contextEn)}”</div>` : ''}
                ${item.sourceId ? `<div style="margin-top:6px"><a href="#/read/${encodeURIComponent(item.sourceId)}" class="vocab-source-link">${escapeHtml(t('vocab.fromReading'))} ${escapeHtml(item.sourceTitle || item.sourceId)}</a></div>` : ''}
              </div>
              <div class="row" style="gap:6px;flex-shrink:0;align-items:center">
                <button type="button" class="btn btn--ghost btn--small" data-act="play" aria-label="${escapeHtml(t('common.listen'))}">🔊</button>
                <button type="button" class="level-chip mastery-pill mastery-pill--${escapeHtml(m)}" data-testid="vocab-mastery-btn">${escapeHtml(masteryLabel(m))}</button>
                <button type="button" class="btn btn--ghost btn--small" data-act="remove" aria-label="${escapeHtml(t('common.delete'))}">✕</button>
              </div>
            </div>
          </div>`);

        card.querySelector('[data-act="play"]').onclick = () => playWordAudio(item);
        card.querySelector('[data-testid="vocab-mastery-btn"]').onclick = () => {
          const next = nextMasteryState(item.mastery || 'new');
          setWordMastery(item.word, next);
          renderSavedTabInto();
        };
        card.querySelector('[data-act="remove"]').onclick = () => {
          removeWordFromVocab(item.word);
          renderSavedTabInto();
        };
        listEl.appendChild(card);
      });
    }

    function renderSavedTabInto() {
      clear(body);
      renderSavedTab(body);
    }

    controls.querySelector('#vocab-saved-search').oninput = (e) => {
      savedQuery = e.target.value;
      renderSavedList();
    };

    body.appendChild(controls);
    body.appendChild(listEl);
    renderSavedList();
  }

  function renderReviewSession(body) {
    const allSaved = Object.values(getState().savedVocab || {});
    const today = localDate();
    const dueNow = shuffle(allSaved.filter((w) => !w.due || w.due <= today));
    const dueSet = new Set(dueNow.map((w) => w.word));
    const notMastered = shuffle(allSaved.filter((w) => !dueSet.has(w.word) && (w.mastery || 'new') !== 'mastered'));
    const rest = shuffle(allSaved.filter((w) => !dueSet.has(w.word) && w.mastery === 'mastered'));
    const prioritized = [...dueNow, ...notMastered, ...rest].slice(0, 10);

    if (prioritized.length === 0) {
      inReview = false;
      render();
      return;
    }

    let idx = 0;
    let masteredCount = 0;
    let revealed = false;
    touchStreak();

    function drawCard() {
      clear(body);
      if (idx >= prioritized.length) {
        body.appendChild(el(`
          <div class="card center pop-in">
            <div style="font-size:2.4rem">🌟</div>
            <h2 class="h2">${t('vocab.reviewDone')}</h2>
            <p class="muted">${masteredCount} / ${prioritized.length} ${t('vocab.know').toLowerCase()}</p>
            <button type="button" class="btn" id="review-back">${t('common.back')}</button>
          </div>`));
        body.querySelector('#review-back').onclick = () => {
          inReview = false;
          render();
        };
        return;
      }

      const item = prioritized[idx];
      const boxLabel = `SRS ${item.box || 1}/5`;
      const card = el(`
        <div class="card">
          <div class="row" style="justify-content:space-between;margin-bottom:12px">
            <div class="row" style="gap:6px">
              <span class="badge">${idx + 1} / ${prioritized.length}</span>
              <span class="badge pill">${escapeHtml(boxLabel)}</span>
            </div>
            <button type="button" class="btn btn--ghost btn--small" id="review-exit">${t('common.close')}</button>
          </div>
          <div class="flashcard ${revealed ? 'is-flipped' : ''}" id="vocab-flashcard">
            <div class="flashcard__inner">
              <div class="flashcard__face">
                <div style="max-width:100%">
                  <div style="font-size:1.75rem">${escapeHtml(item.word)}</div>
                  ${item.ipa ? `<div class="muted" style="font-size:0.95rem;margin-top:6px">${escapeHtml(item.ipa)}</div>` : ''}
                  ${item.contextEn ? `<div class="vocab-context" style="font-size:0.92rem;font-weight:500;margin-top:12px">“${escapeHtml(item.contextEn)}”</div>` : ''}
                </div>
              </div>
              <div class="flashcard__face flashcard__face--back">
                <div style="max-width:100%">
                  <div>${escapeHtml(item.es || item.defEn || item.word)}</div>
                  ${item.defEn && item.es ? `<div style="font-size:0.88rem;opacity:0.92;margin-top:8px;font-weight:500">${escapeHtml(item.defEn)}</div>` : ''}
                  ${item.contextEs ? `<div style="font-size:0.86rem;opacity:0.9;margin-top:10px;font-style:italic;font-weight:500">“${escapeHtml(item.contextEs)}”</div>` : ''}
                </div>
              </div>
            </div>
          </div>
          <div class="row" style="justify-content:center;gap:8px;margin-top:12px">
            <button type="button" class="btn btn--ghost btn--small" id="review-play">🔊 ${t('common.listen')}</button>
            <button type="button" class="btn btn--ghost btn--small" id="review-slow">🐢 ${t('common.slow')}</button>
            ${item.contextEn ? `<button type="button" class="btn btn--ghost btn--small" id="review-ctx-play">💬 ${t('vocab.listenSentence')}</button>` : ''}
          </div>
          <div class="row" style="justify-content:center;gap:10px;margin-top:14px">
            <button type="button" class="btn btn--ghost" id="review-learning">${t('vocab.stillLearning')}</button>
            <button type="button" class="btn" id="review-know">${t('vocab.know')}</button>
          </div>
        </div>`);

      card.querySelector('#review-exit').onclick = () => {
        inReview = false;
        cancelAllAudio();
        render();
      };
      card.querySelector('#vocab-flashcard').onclick = () => {
        revealed = !revealed;
        card.querySelector('#vocab-flashcard').classList.toggle('is-flipped', revealed);
      };
      card.querySelector('#review-play').onclick = () => playWordAudio(item);
      card.querySelector('#review-slow').onclick = () => playWordAudio(item, { slow: true });
      const ctxBtn = card.querySelector('#review-ctx-play');
      if (ctxBtn) ctxBtn.onclick = () => speak(item.contextEn);

      card.querySelector('#review-learning').onclick = () => {
        reviewWordSrs(item.word, false);
        toast(`🔁 ${t('vocab.nextReviewDays')} 1 ${t('vocab.days')}`);
        addXp(1);
        idx += 1;
        revealed = false;
        drawCard();
      };
      card.querySelector('#review-know').onclick = () => {
        const res = reviewWordSrs(item.word, true);
        if (res) toast(`✓ ${t('vocab.nextReviewDays')} ${res.days} ${t('vocab.days')}`);
        masteredCount += 1;
        addXp(3);
        idx += 1;
        revealed = false;
        drawCard();
      };

      body.appendChild(card);
    }

    drawCard();
  }

  function renderDictTab(body) {
    const searchCard = el(`
      <div class="studio-card">
        <p class="muted" style="margin:0 0 10px">${t('vocab.dictPrompt')}</p>
        <form class="row" id="vocab-dict-form" style="gap:8px">
          <input type="search" class="input" id="vocab-dict-input" style="flex:1"
            value="${escapeHtml(dictQuery)}" placeholder="${escapeHtml(t('vocab.dictSearch'))}" />
          <button type="submit" class="btn" id="vocab-dict-btn">${t('vocab.dictSearchBtn')}</button>
        </form>
      </div>`);

    const resultWrap = el('<div id="vocab-dict-result"></div>');
    const instantWrap = el('<div id="vocab-dict-instant"></div>');

    function renderResultCard() {
      clear(resultWrap);
      if (!dictResult || !dictResult.word) return;
      const isSaved = !!getState().savedVocab?.[dictResult.word];
      const card = el(`
        <div class="card">
          <div class="row" style="justify-content:space-between;align-items:flex-start;gap:12px">
            <div style="min-width:0;flex:1">
              <div class="row" style="gap:8px;align-items:baseline">
                <h2 style="margin:0;font-size:1.35rem">${escapeHtml(dictResult.word)}</h2>
                ${dictResult.ipa ? `<span class="muted">${escapeHtml(dictResult.ipa)}</span>` : ''}
                ${dictResult.pos ? `<span class="badge">${escapeHtml(dictResult.pos)}</span>` : ''}
              </div>
              <div style="margin-top:8px;font-size:1.05rem;font-weight:700">
                ${dictResult.es ? escapeHtml(dictResult.es) : `<span class="muted">${escapeHtml(t('inspector.noMeaningOffline'))}</span>`}
              </div>
              ${dictResult.defEn ? `<p class="muted" style="margin:6px 0 0">${escapeHtml(dictResult.defEn)}</p>` : ''}
              ${dictResult.exampleEn ? `<p class="muted" style="margin:6px 0 0;font-style:italic">“${escapeHtml(dictResult.exampleEn)}”</p>` : ''}
            </div>
            <div class="row" style="gap:6px;flex-shrink:0">
              <button type="button" class="btn btn--ghost btn--small" id="dict-play">${t('common.listen')}</button>
              <button type="button" class="btn btn--ghost btn--small" id="dict-slow">${t('common.slow')}</button>
              <button type="button" class="btn btn--small ${isSaved ? 'btn--ghost' : ''}" id="dict-save">
                ${isSaved ? t('inspector.saved') : t('inspector.save')}
              </button>
            </div>
          </div>
        </div>`);

      card.querySelector('#dict-play').onclick = () => playWordAudio(dictResult);
      card.querySelector('#dict-slow').onclick = () => playWordAudio(dictResult, { slow: true });
      card.querySelector('#dict-save').onclick = () => {
        if (getState().savedVocab?.[dictResult.word]) {
          removeWordFromVocab(dictResult.word);
        } else {
          saveWordToVocab(dictResult, {});
          toast(`${t('inspector.saved')}: ${dictResult.word}`);
        }
        renderResultCard();
      };
      resultWrap.appendChild(card);
    }

    function renderInstantMatches(queryStr) {
      clear(instantWrap);
      const q = String(queryStr || '').trim().toLowerCase();
      if (!q) return;
      const matches = lexicon
        .filter((item) => {
          const en = String(item.en || '').toLowerCase();
          const es = String(item.es || '').toLowerCase();
          return en.includes(q) || es.includes(q);
        })
        .slice(0, 12);

      if (matches.length === 0) return;

      const list = el('<div class="list-group"></div>');
      matches.forEach((m) => {
        const cleanKey = String(m.en || '').toLowerCase().trim();
        const isSaved = !!getState().savedVocab?.[cleanKey];
        const row = el(`
          <div class="list-row" style="cursor:default">
            <div class="list-row__body">
              <div class="list-row__title">${escapeHtml(m.en)} <span class="badge">${escapeHtml(m.level || 'A1')}</span></div>
              <div class="list-row__sub">${escapeHtml(m.es)}</div>
            </div>
            <div class="row" style="gap:6px">
              <button type="button" class="btn btn--ghost btn--small" data-act="hear">🔊</button>
              <button type="button" class="btn btn--small ${isSaved ? 'btn--ghost' : ''}" data-act="save">
                ${isSaved ? '✓' : '+'}
              </button>
            </div>
          </div>`);

        row.querySelector('[data-act="hear"]').onclick = () => playWordAudio(m.en);
        row.querySelector('[data-act="save"]').onclick = () => {
          if (getState().savedVocab?.[cleanKey]) {
            removeWordFromVocab(cleanKey);
          } else {
            saveWordToVocab({ word: cleanKey, lemma: cleanKey, es: m.es, level: m.level || 'A1' }, {});
            toast(`${t('inspector.saved')}: ${m.en}`);
          }
          renderInstantMatches(searchCard.querySelector('#vocab-dict-input').value);
        };
        list.appendChild(row);
      });
      instantWrap.appendChild(list);
    }

    const inputEl = searchCard.querySelector('#vocab-dict-input');
    inputEl.oninput = (e) => {
      dictQuery = e.target.value;
      renderInstantMatches(dictQuery);
    };

    searchCard.querySelector('#vocab-dict-form').onsubmit = async (e) => {
      e.preventDefault();
      const q = inputEl.value.trim();
      if (!q) return;
      dictQuery = q;
      const btn = searchCard.querySelector('#vocab-dict-btn');
      btn.disabled = true;
      try {
        dictResult = await lookupWord(q);
        renderResultCard();
      } finally {
        btn.disabled = false;
      }
    };

    body.appendChild(searchCard);
    body.appendChild(resultWrap);
    body.appendChild(instantWrap);
    renderResultCard();
    if (dictQuery) renderInstantMatches(dictQuery);
  }

  render();
}
