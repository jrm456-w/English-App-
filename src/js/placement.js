/* Initial 10-question Reading + Listening placement test + anytime manual CEFR selector. */
import { el, clear, toast, escapeHtml } from './ui.js';
import { t } from './i18n.js';
import { loadPlacement } from './data.js';
import { LEVELS, setManualLevel } from './progression.js';
import { getState, setState } from './store.js';
import { speak, cancelAllAudio } from './speech.js';
import { navigate } from './router.js';

function computePlacedLevel(score, total) {
  const ratio = total > 0 ? score / total : 0;
  if (ratio >= 0.85) return 'C1';
  if (ratio >= 0.65) return 'B2';
  if (ratio >= 0.45) return 'B1';
  if (ratio >= 0.25) return 'A2';
  return 'A1';
}

export function renderPlacement(params, view) {
  let targetView = view;
  if (params && params.nodeType === 1 && !view) {
    targetView = params;
  }
  if (!targetView) targetView = document.getElementById('view');

  let questions = [];
  let idx = 0;
  let selectedOption = null;
  let answeredCurrent = false;
  let readingCorrect = 0;
  let readingTotal = 0;
  let listeningCorrect = 0;
  let listeningTotal = 0;
  let totalScore = 0;

  function renderIntro() {
    cancelAllAudio();
    const s = getState();
    clear(targetView);

    const intro = el(`
      <div data-testid="placement-intro">
        <div class="hero">
          <div class="badge" style="background:rgba(255,255,255,0.2);color:#fff;border-color:transparent;margin-bottom:10px">
            📖 + 🎧 EngFlow
          </div>
          <h1 class="h1">${escapeHtml(t('placement.title'))}</h1>
          <p style="margin:0;opacity:0.95">${escapeHtml(t('placement.subtitle'))}</p>
        </div>

        <div class="studio-card">
          <button type="button" class="btn btn--block" id="placement-start">${escapeHtml(t('placement.start'))}</button>
        </div>

        <div class="studio-card">
          <div style="font-weight:800;margin-bottom:4px">${escapeHtml(t('placement.manualTitle'))}</div>
          <p class="muted" style="font-size:var(--fs-sm);margin:0 0 12px">${escapeHtml(t('placement.manualHint'))}</p>
          <div class="row" data-testid="placement-manual-levels" style="gap:8px"></div>
        </div>
      </div>
    `);

    const manualWrap = intro.querySelector('[data-testid="placement-manual-levels"]');
    LEVELS.forEach((lvl) => {
      const btn = el(`
        <button type="button" class="level-chip ${s.onboarded && s.level === lvl ? 'is-active' : ''}" data-testid="manual-level-btn" data-level="${lvl}">
          ${lvl}
        </button>
      `);
      btn.onclick = () => {
        setManualLevel(lvl);
        setState({ onboarded: true });
        toast(`${t('home.activeLevel')}: ${lvl}`);
        navigate('/home');
      };
      manualWrap.appendChild(btn);
    });

    const startBtn = intro.querySelector('#placement-start');
    startBtn.onclick = async () => {
      startBtn.disabled = true;
      try {
        const data = await loadPlacement();
        questions = Array.isArray(data?.questions) ? data.questions : [];
      } catch {
        questions = [];
      }
      if (!questions.length) {
        startBtn.disabled = false;
        toast(t('common.wrong'));
        return;
      }
      idx = 0;
      totalScore = 0;
      readingCorrect = 0;
      readingTotal = 0;
      listeningCorrect = 0;
      listeningTotal = 0;
      renderQuestion();
    };

    targetView.appendChild(intro);
  }

  function renderQuestion() {
    cancelAllAudio();
    const q = questions[idx];
    if (!q) {
      renderResult();
      return;
    }

    selectedOption = null;
    answeredCurrent = false;
    let showHint = false;
    const isListening = q.type === 'listening';
    const pct = Math.round(((idx + 1) / questions.length) * 100);

    clear(targetView);

    const card = el(`
      <div data-testid="placement-question">
        <div class="topbar">
          <div>
            <div class="topbar__sub">${escapeHtml(t('placement.questionOf'))} ${idx + 1} ${escapeHtml(t('placement.of'))} ${questions.length}</div>
          </div>
          <div class="row" style="gap:6px">
            <span class="badge">${isListening ? '🎧 ' + escapeHtml(t('placement.listeningBadge')) : '📖 ' + escapeHtml(t('placement.readingBadge'))}</span>
            <span class="badge pill">${escapeHtml(q.level || 'A1')}</span>
          </div>
        </div>

        <div class="progress" style="margin-bottom:16px">
          <div class="progress__fill" style="width:${pct}%"></div>
        </div>

        <div class="studio-card">
          ${!isListening && q.passage ? `
            <div style="padding:14px;border-radius:var(--radius-sm);background:var(--c-surface-2);border:1px solid var(--c-border);margin-bottom:14px;line-height:1.65;font-size:1.04rem">
              ${escapeHtml(q.passage)}
            </div>
          ` : ''}

          ${isListening ? `
            <div style="padding:14px;border-radius:var(--radius-sm);background:var(--c-surface-2);border:1px solid var(--c-border);margin-bottom:14px">
              <div class="row" style="gap:8px;margin-bottom:10px">
                <button type="button" class="btn btn--small" data-testid="placement-listen-btn" id="pl-listen">${escapeHtml(t('placement.playAudio'))}</button>
                <button type="button" class="btn btn--ghost btn--small" id="pl-listen-slow">${escapeHtml(t('placement.playSlow'))}</button>
                <button type="button" class="btn btn--ghost btn--small" id="pl-hint-toggle">${escapeHtml(t('placement.noAudioFallback'))}</button>
              </div>
              <div id="pl-hint-box" hidden style="padding:10px 12px;border-radius:var(--radius-sm);background:var(--c-surface);border:1px dashed var(--c-border);font-size:var(--fs-sm);color:var(--c-text-muted)">
                ${escapeHtml(q.transcript_hint || q.audio || '')}
              </div>
            </div>
          ` : ''}

          <h2 class="h2" style="margin-top:0;font-size:1.15rem">${escapeHtml(q.prompt || '')}</h2>
          <div id="pl-options"></div>
          <div id="pl-feedback"></div>
          <button type="button" class="btn btn--block" id="placement-next" disabled style="margin-top:10px">
            ${idx === questions.length - 1 ? escapeHtml(t('placement.finish')) : escapeHtml(t('placement.next'))}
          </button>
        </div>
      </div>
    `);

    if (isListening) {
      const playBtn = card.querySelector('#pl-listen');
      const slowBtn = card.querySelector('#pl-listen-slow');
      const hintBtn = card.querySelector('#pl-hint-toggle');
      const hintBox = card.querySelector('#pl-hint-box');

      playBtn.onclick = () => speak(q.audio || '');
      slowBtn.onclick = () => speak(q.audio || '', { rate: 0.7 });
      hintBtn.onclick = () => {
        showHint = !showHint;
        hintBox.hidden = !showHint;
        hintBtn.textContent = showHint ? t('placement.hideTranscript') : t('placement.noAudioFallback');
      };
    }

    const optsWrap = card.querySelector('#pl-options');
    const feedbackEl = card.querySelector('#pl-feedback');
    const nextBtn = card.querySelector('#placement-next');

    (q.options || []).forEach((opt) => {
      const btn = el(`
        <button type="button" class="option" data-testid="placement-option">${escapeHtml(opt)}</button>
      `);
      btn.onclick = () => {
        if (answeredCurrent) return;
        answeredCurrent = true;
        selectedOption = opt;
        const isCorrect = opt === q.answer;

        if (isListening) {
          listeningTotal += 1;
          if (isCorrect) listeningCorrect += 1;
        } else {
          readingTotal += 1;
          if (isCorrect) readingCorrect += 1;
        }
        if (isCorrect) totalScore += 1;

        optsWrap.querySelectorAll('[data-testid="placement-option"]').forEach((oBtn) => {
          oBtn.disabled = true;
          const val = oBtn.textContent;
          if (val === q.answer) oBtn.classList.add('is-correct');
          else if (oBtn === btn && !isCorrect) oBtn.classList.add('is-wrong');
        });

        feedbackEl.innerHTML = `<div class="feedback ${isCorrect ? 'feedback--ok' : 'feedback--no'}">
          ${isCorrect ? escapeHtml(t('common.correct')) : `${escapeHtml(t('common.wrong'))} · ${escapeHtml(q.answer)}`}
        </div>`;

        nextBtn.disabled = false;
      };
      optsWrap.appendChild(btn);
    });

    nextBtn.onclick = () => {
      if (!answeredCurrent || selectedOption === null) return;
      idx += 1;
      renderQuestion();
    };

    targetView.appendChild(card);
  }

  function renderResult() {
    cancelAllAudio();
    const total = questions.length || 10;
    const placedLevel = computePlacedLevel(totalScore, total);
    const takenAt = Date.now();

    setState({
      onboarded: true,
      level: placedLevel,
      recommendedLevel: placedLevel,
      levelUpdatedAt: takenAt,
      levelPinned: false,
      quizScore: totalScore,
      placementResult: {
        level: placedLevel,
        score: totalScore,
        total,
        readingCorrect,
        readingTotal,
        listeningCorrect,
        listeningTotal,
        takenAt
      }
    });

    clear(targetView);

    const resCard = el(`
      <div data-testid="placement-result">
        <div class="hero center">
          <div style="font-size:0.9rem;opacity:0.9;font-weight:700">${escapeHtml(t('placement.resultTitle'))}</div>
          <div style="font-size:3rem;font-weight:900;line-height:1.1;margin:8px 0">${escapeHtml(placedLevel)}</div>
          <div style="font-weight:700">${escapeHtml(t('common.score'))}: ${totalScore} / ${total}</div>
        </div>

        <div class="grid grid--2" style="margin-bottom:16px">
          <div class="stat">
            <div class="stat__num">${readingCorrect}/${readingTotal}</div>
            <div class="stat__label">📖 ${escapeHtml(t('placement.readingScore'))}</div>
          </div>
          <div class="stat">
            <div class="stat__num">${listeningCorrect}/${listeningTotal}</div>
            <div class="stat__label">🎧 ${escapeHtml(t('placement.listeningScore'))}</div>
          </div>
        </div>

        <div class="studio-card">
          <div style="font-weight:800;margin-bottom:8px">${escapeHtml(t('placement.manualTitle'))}</div>
          <div class="row" data-testid="placement-manual-levels" style="gap:8px;margin-bottom:16px"></div>
          <div class="row" style="gap:10px">
            <button type="button" class="btn" id="pl-go-home" style="flex:1">${escapeHtml(t('placement.goHome'))}</button>
            <button type="button" class="btn btn--ghost" id="pl-retake">${escapeHtml(t('placement.retake'))}</button>
          </div>
        </div>
      </div>
    `);

    const manualWrap = resCard.querySelector('[data-testid="placement-manual-levels"]');
    LEVELS.forEach((lvl) => {
      const btn = el(`
        <button type="button" class="level-chip ${lvl === placedLevel ? 'is-active' : ''}" data-testid="manual-level-btn" data-level="${lvl}">
          ${lvl}
        </button>
      `);
      btn.onclick = () => {
        setManualLevel(lvl);
        toast(`${t('home.activeLevel')}: ${lvl}`);
        navigate('/home');
      };
      manualWrap.appendChild(btn);
    });

    resCard.querySelector('#pl-go-home').onclick = () => navigate('/home');
    resCard.querySelector('#pl-retake').onclick = () => renderIntro();

    targetView.appendChild(resCard);
  }

  renderIntro();
}
