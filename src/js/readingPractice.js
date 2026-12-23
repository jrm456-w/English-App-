/* Reading-linked Guided Listening, Pronunciation/Shadowing, and Comprehension Practice. */
import { el, clear, escapeHtml, shuffle } from './ui.js';
import { t } from './i18n.js';
import { getState } from './store.js';
import { getAllReadings, loadLexicon } from './data.js';
import { normalizeWordToken } from './dictionaryService.js';
import { speak, sttSupported, listenOnce, normalize, cancelAllAudio, currentRate } from './speech.js';
import { recordPracticeResult, markReadingCompleted } from './progression.js';

const FALLBACK_DISTRACTORS = ['morning', 'window', 'travel', 'garden', 'bridge', 'story', 'letter', 'moment'];

function pickKeySentences(reading, max = 5) {
  const list = (reading?.sentences || []).filter((s) => s && s.en && s.en.trim().length > 0);
  if (list.length <= max) return list;
  const picked = [];
  const step = (list.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) {
    picked.push(list[Math.round(i * step)]);
  }
  return picked;
}

async function getDistractorPool(reading) {
  const pool = new Set();
  for (const s of reading?.sentences || []) {
    for (const raw of String(s.en || '').split(/\s+/)) {
      const { clean } = normalizeWordToken(raw);
      if (clean && clean.length >= 3) pool.add(clean);
    }
  }
  try {
    const lex = await loadLexicon();
    for (let i = 0; i < lex.length && pool.size < 180; i++) {
      const w = String(lex[i]?.en || '').trim();
      if (w && !w.includes(' ') && /^[a-zA-Z]{3,}$/.test(w)) {
        pool.add(w.toLowerCase());
      }
    }
  } catch {
    // Use fallback distractors below if offline lexicon fetch fails
  }
  for (const w of FALLBACK_DISTRACTORS) pool.add(w);
  return Array.from(pool);
}

function buildGapQuestion(sentenceObj, pool) {
  const text = String(sentenceObj?.en || '').trim();
  const tokens = text.split(/\s+/);
  const candidates = [];
  tokens.forEach((tok, idx) => {
    const { clean } = normalizeWordToken(tok);
    if (clean && clean.length >= 3) candidates.push({ tok, clean, idx });
  });
  if (candidates.length === 0) {
    tokens.forEach((tok, idx) => {
      const { clean } = normalizeWordToken(tok);
      if (clean) candidates.push({ tok, clean, idx });
    });
  }
  if (candidates.length === 0) return null;

  // Prefer a longer, meaningful word
  candidates.sort((a, b) => b.clean.length - a.clean.length);
  const chosen = candidates[Math.min(candidates.length - 1, Math.floor(candidates.length / 3))];
  const blanked = tokens
    .map((tok, i) => (i === chosen.idx ? tok.replace(/[a-zA-Z0-9'’-]+/, '_____') : tok))
    .join(' ');

  const distractors = shuffle(pool.filter((w) => w !== chosen.clean)).slice(0, 3);
  const options = shuffle([chosen.clean, ...distractors]);

  return {
    full: text,
    es: sentenceObj?.es || '',
    blanked,
    answer: chosen.clean,
    options
  };
}

function computeWordDiff(expectedStr, actualStr) {
  const expWords = normalize(expectedStr).split(' ').filter(Boolean);
  const actWords = normalize(actualStr).split(' ').filter(Boolean);

  if (expWords.length === 0) return { html: '', ratio: 0 };

  // LCS DP table for clean word-by-word diff
  const m = expWords.length;
  const n = actWords.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = expWords[i] === actWords[j]
        ? 1 + dp[i + 1][j + 1]
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const parts = [];
  let i = 0;
  let j = 0;
  let matched = 0;
  while (i < m && j < n) {
    if (expWords[i] === actWords[j]) {
      parts.push(`<span class="diff-ok">${escapeHtml(expWords[i])}</span>`);
      matched += 1;
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      parts.push(`<span class="diff-miss">${escapeHtml(expWords[i])}</span>`);
      i += 1;
    } else {
      parts.push(`<span class="diff-extra">${escapeHtml(actWords[j])}</span>`);
      j += 1;
    }
  }
  while (i < m) {
    parts.push(`<span class="diff-miss">${escapeHtml(expWords[i])}</span>`);
    i += 1;
  }
  while (j < n) {
    parts.push(`<span class="diff-extra">${escapeHtml(actWords[j])}</span>`);
    j += 1;
  }

  return {
    html: parts.join(' '),
    ratio: matched / Math.max(1, m)
  };
}

function getIpaHintsForSentence(sentenceEn, reading) {
  const s = getState();
  const glossaryMap = new Map();
  for (const g of reading?.glossary || []) {
    if (g?.en && g?.ipa) glossaryMap.set(String(g.en).toLowerCase().trim(), g.ipa);
  }
  const saved = s.savedVocab || {};
  const hints = [];
  const seen = new Set();
  for (const raw of String(sentenceEn || '').split(/\s+/)) {
    const { clean, lemmaCandidates } = normalizeWordToken(raw);
    if (!clean || seen.has(clean)) continue;
    let ipa = '';
    for (const c of lemmaCandidates) {
      if (glossaryMap.has(c)) { ipa = glossaryMap.get(c); break; }
      if (saved[c]?.ipa) { ipa = saved[c].ipa; break; }
    }
    if (ipa) {
      seen.add(clean);
      hints.push({ word: clean, ipa });
    }
  }
  return hints.slice(0, 4);
}

export async function renderReadingPractice(reading, container, onUpdated) {
  let activeSubTab = 'listening';
  const pool = await getDistractorPool(reading);
  const allReadings = await getAllReadings();
  const items = pickKeySentences(reading, 5);

  function renderShell() {
    cancelAllAudio();
    clear(container);

    const tabs = el(`
      <div class="seg-tabs" role="tablist">
        <button type="button" class="seg-tab ${activeSubTab === 'listening' ? 'is-active' : ''}"
          data-testid="practice-listening-tab" role="tab" aria-selected="${activeSubTab === 'listening'}">
          ${t('practice.listeningTab')}
        </button>
        <button type="button" class="seg-tab ${activeSubTab === 'pronunciation' ? 'is-active' : ''}"
          data-testid="practice-pronunciation-tab" role="tab" aria-selected="${activeSubTab === 'pronunciation'}">
          ${t('practice.pronunciationTab')}
        </button>
      </div>`);

    tabs.querySelector('[data-testid="practice-listening-tab"]').onclick = () => {
      activeSubTab = 'listening';
      renderShell();
    };
    tabs.querySelector('[data-testid="practice-pronunciation-tab"]').onclick = () => {
      activeSubTab = 'pronunciation';
      renderShell();
    };

    container.appendChild(tabs);
    const body = el('<div class="practice-body"></div>');
    container.appendChild(body);

    if (activeSubTab === 'listening') renderListening(body);
    else renderPronunciation(body);
  }

  function renderListening(body) {
    if (items.length === 0) {
      body.appendChild(el(`<div class="card muted">${t('practice.quizEmpty')}</div>`));
      return;
    }

    let mode = 'dictation'; // 'dictation' | 'gap'
    let idx = 0;
    let correct = 0;
    let checked = false;

    function draw() {
      clear(body);
      if (idx >= items.length) {
        const total = Math.max(1, items.length);
        const res = recordPracticeResult(reading.id, 'listening', correct, total, allReadings);
        if (typeof onUpdated === 'function') onUpdated(res);

        const doneCard = el(`
          <div class="card center pop-in">
            <div style="font-size:2.4rem">🎧</div>
            <h2 class="h2" style="margin-top:8px">${t('practice.sessionDone')}</h2>
            <p class="muted">${t('practice.accuracy')}: <strong>${res.pct}%</strong> (${correct} / ${total}) · +${res.xpEarned} XP</p>
            <div class="row" style="justify-content:center;margin-top:14px">
              <button type="button" class="btn btn--ghost" id="listening-retry">${t('common.retry')}</button>
            </div>
          </div>`);
        doneCard.querySelector('#listening-retry').onclick = () => {
          idx = 0;
          correct = 0;
          checked = false;
          draw();
        };
        body.appendChild(doneCard);
        return;
      }

      const sentence = items[idx];
      const gapItem = buildGapQuestion(sentence, pool);

      const card = el(`
        <div class="card">
          <div class="row" style="justify-content:space-between;margin-bottom:10px">
            <span class="badge">${idx + 1} / ${items.length}</span>
            <div class="row" style="gap:6px">
              <button type="button" class="level-chip ${mode === 'dictation' ? 'is-active' : ''}" id="mode-dict">
                ${t('practice.modeDictation')}
              </button>
              <button type="button" class="level-chip ${mode === 'gap' ? 'is-active' : ''}" id="mode-gap" ${gapItem ? '' : 'disabled'}>
                ${t('practice.modeGapFill')}
              </button>
            </div>
          </div>
          <p class="muted" style="margin:0 0 12px">${t('practice.listeningIntro')}</p>
          <div class="row" style="margin-bottom:14px">
            <button type="button" class="btn" id="practice-play-audio">${t('practice.playSentence')}</button>
            <button type="button" class="btn btn--ghost" id="practice-play-slow">${t('practice.playSlow')}</button>
          </div>
          <div id="listening-stage"></div>
          <div id="listening-feedback"></div>
          <div class="row" style="margin-top:14px;justify-content:flex-end">
            <button type="button" class="btn" id="practice-next-btn" hidden>
              ${idx === items.length - 1 ? t('common.finish') : t('common.next')}
            </button>
          </div>
        </div>`);

      card.querySelector('#mode-dict').onclick = () => {
        if (mode === 'dictation') return;
        mode = 'dictation';
        checked = false;
        draw();
      };
      card.querySelector('#mode-gap').onclick = () => {
        if (mode === 'gap' || !gapItem) return;
        mode = 'gap';
        checked = false;
        draw();
      };

      card.querySelector('#practice-play-audio').onclick = () => {
        speak(sentence.en, { rate: currentRate() });
      };
      card.querySelector('#practice-play-slow').onclick = () => {
        speak(sentence.en, { rate: 0.7 });
      };

      const stage = card.querySelector('#listening-stage');
      const fb = card.querySelector('#listening-feedback');
      const nextBtn = card.querySelector('#practice-next-btn');

      nextBtn.onclick = () => {
        idx += 1;
        checked = false;
        draw();
      };

      if (mode === 'dictation' || !gapItem) {
        stage.appendChild(el(`
          <div>
            <textarea class="input" id="practice-dictation-input" rows="3" placeholder="${escapeHtml(t('practice.dictationPlaceholder'))}"></textarea>
            <div class="row" style="margin-top:10px">
              <button type="button" class="btn" id="practice-check-btn">${t('common.check')}</button>
            </div>
          </div>`));

        const inputEl = stage.querySelector('#practice-dictation-input');
        const checkBtn = stage.querySelector('#practice-check-btn');
        checkBtn.onclick = () => {
          if (checked) return;
          const typed = inputEl.value.trim();
          const diff = computeWordDiff(sentence.en, typed);
          const isOk = diff.ratio >= 0.75;
          checked = true;
          if (isOk) correct += 1;
          checkBtn.disabled = true;
          inputEl.disabled = true;
          fb.innerHTML = `
            <div class="feedback ${isOk ? 'feedback--ok' : 'feedback--no'}">
              ${isOk ? '✅ ' + escapeHtml(t('common.correct')) : '❌ ' + escapeHtml(t('common.wrong'))} (${Math.round(diff.ratio * 100)}%)
              <div class="diff-wrap">${diff.html}</div>
              <div class="muted" style="margin-top:8px;font-size:0.9rem">
                <strong>EN:</strong> ${escapeHtml(sentence.en)}
                ${sentence.es ? `<br><strong>ES:</strong> ${escapeHtml(sentence.es)}` : ''}
              </div>
            </div>`;
          nextBtn.hidden = false;
        };
      } else {
        stage.appendChild(el(`
          <div>
            <p style="font-weight:700;margin:0 0 8px">${t('practice.gapPrompt')}</p>
            <div class="studio-card" style="padding:14px;background:var(--c-surface-2);margin-bottom:12px">
              <div style="font-size:1.08rem;font-weight:700;line-height:1.6">${escapeHtml(gapItem.blanked)}</div>
            </div>
            <div id="gap-options"></div>
          </div>`));

        const optsWrap = stage.querySelector('#gap-options');
        gapItem.options.forEach((opt) => {
          const btn = el(`<button type="button" class="option">${escapeHtml(opt)}</button>`);
          btn.onclick = () => {
            if (checked) return;
            checked = true;
            const isOk = opt === gapItem.answer;
            if (isOk) {
              correct += 1;
              btn.classList.add('is-correct');
            } else {
              btn.classList.add('is-wrong');
              optsWrap.querySelectorAll('.option').forEach((b) => {
                if (b.textContent === gapItem.answer) b.classList.add('is-correct');
              });
            }
            fb.innerHTML = `
              <div class="feedback ${isOk ? 'feedback--ok' : 'feedback--no'}">
                ${isOk ? '✅ ' + escapeHtml(t('common.correct')) : '❌ ' + escapeHtml(t('common.wrong'))}
                <div class="muted" style="margin-top:6px;font-size:0.9rem">${escapeHtml(gapItem.full)}</div>
              </div>`;
            nextBtn.hidden = false;
          };
          optsWrap.appendChild(btn);
        });
      }

      body.appendChild(card);
    }

    draw();
  }

  function renderPronunciation(body) {
    if (items.length === 0) {
      body.appendChild(el(`<div class="card muted">${t('practice.quizEmpty')}</div>`));
      return;
    }

    let idx = 0;
    let correct = 0;
    let stepDone = false;
    const hasStt = sttSupported();

    function draw() {
      clear(body);
      if (idx >= items.length) {
        const total = Math.max(1, items.length);
        const res = recordPracticeResult(reading.id, 'pronunciation', correct, total, allReadings);
        if (typeof onUpdated === 'function') onUpdated(res);

        const doneCard = el(`
          <div class="card center pop-in">
            <div style="font-size:2.4rem">🗣️</div>
            <h2 class="h2" style="margin-top:8px">${t('practice.sessionDone')}</h2>
            <p class="muted">${t('practice.accuracy')}: <strong>${res.pct}%</strong> (${correct} / ${total}) · +${res.xpEarned} XP</p>
            <div class="row" style="justify-content:center;margin-top:14px">
              <button type="button" class="btn btn--ghost" id="pron-retry">${t('common.retry')}</button>
            </div>
          </div>`);
        doneCard.querySelector('#pron-retry').onclick = () => {
          idx = 0;
          correct = 0;
          stepDone = false;
          draw();
        };
        body.appendChild(doneCard);
        return;
      }

      const sentence = items[idx];
      const ipaHints = getIpaHintsForSentence(sentence.en, reading);
      const discItem = buildGapQuestion(sentence, pool);
      const targetWord = discItem ? discItem.answer : (normalizeWordToken(sentence.en.split(/\s+/)[0] || 'hello').clean || 'hello');
      const discOptions = discItem ? discItem.options : shuffle([targetWord, ...shuffle(pool.filter((w) => w !== targetWord)).slice(0, 3)]);

      let shadowConfirmed = false;
      let discAnswered = false;
      let micPassed = false;

      const card = el(`
        <div class="card">
          <div class="row" style="justify-content:space-between;margin-bottom:10px">
            <span class="badge">${idx + 1} / ${items.length}</span>
            <span class="badge">${t('practice.pronunciationTab')}</span>
          </div>
          <p class="muted" style="margin:0 0 10px">${t('practice.pronIntro')}</p>

          <div class="studio-card" style="padding:14px;background:var(--c-surface-2);margin-bottom:12px">
            <div style="font-size:1.12rem;font-weight:700;line-height:1.6">${escapeHtml(sentence.en)}</div>
            ${sentence.es ? `<div class="muted" style="margin-top:6px;font-size:0.9rem">${escapeHtml(sentence.es)}</div>` : ''}
            ${ipaHints.length ? `<div class="row" style="margin-top:8px;gap:6px">${ipaHints.map((h) => `<span class="badge">${escapeHtml(h.word)} · ${escapeHtml(h.ipa)}</span>`).join('')}</div>` : ''}
          </div>

          <div class="row" style="margin-bottom:14px">
            <button type="button" class="btn" id="pron-play-model">${t('practice.hearModel')}</button>
            <button type="button" class="btn btn--ghost" id="pron-play-slow">${t('practice.playSlow')}</button>
            ${hasStt ? `<button type="button" class="btn btn--accent" id="pron-mic-btn">${t('practice.speakMic')}</button>` : ''}
          </div>

          <div id="pron-mic-result"></div>

          <div class="studio-card" style="padding:14px;background:var(--c-surface-2);margin-top:10px">
            <p class="muted" style="margin:0 0 10px;font-size:0.88rem">${t('practice.micFallbackNote')}</p>
            <div class="row" style="margin-bottom:12px">
              <button type="button" class="btn btn--ghost btn--small" id="pron-shadow-confirm-btn">${t('practice.shadowConfirm')}</button>
              <button type="button" class="btn btn--ghost btn--small" id="pron-play-target">${escapeHtml(t('common.listen'))}</button>
            </div>
            <p style="font-weight:700;margin:0 0 8px">${t('practice.chooseHeard')}</p>
            <div id="pron-options"></div>
          </div>

          <div id="pron-feedback"></div>
          <div class="row" style="margin-top:14px;justify-content:flex-end">
            <button type="button" class="btn" id="pron-next-btn" hidden>
              ${idx === items.length - 1 ? t('common.finish') : t('common.next')}
            </button>
          </div>
        </div>`);

      card.querySelector('#pron-play-model').onclick = () => {
        speak(sentence.en, { rate: currentRate() });
      };
      card.querySelector('#pron-play-slow').onclick = () => {
        speak(sentence.en, { rate: 0.7 });
      };
      card.querySelector('#pron-play-target').onclick = () => {
        speak(targetWord, { rate: currentRate() });
      };

      const micResultEl = card.querySelector('#pron-mic-result');
      const fbEl = card.querySelector('#pron-feedback');
      const nextBtn = card.querySelector('#pron-next-btn');
      const shadowBtn = card.querySelector('#pron-shadow-confirm-btn');
      const optsWrap = card.querySelector('#pron-options');

      function maybeFinishStep(isCorrect) {
        if (stepDone) return;
        stepDone = true;
        if (isCorrect) correct += 1;
        nextBtn.hidden = false;
      }

      if (hasStt) {
        const micBtn = card.querySelector('#pron-mic-btn');
        micBtn.onclick = async () => {
          if (stepDone) return;
          micBtn.disabled = true;
          micBtn.textContent = t('practice.listeningMic');
          try {
            const alts = await listenOnce({ lang: 'en-US', timeoutMs: 8000 });
            const expWords = normalize(sentence.en).split(' ').filter(Boolean);
            let bestRatio = 0;
            let bestTranscript = alts[0] || '';
            for (const alt of alts) {
              const gotSet = new Set(normalize(alt).split(' ').filter(Boolean));
              const matches = expWords.filter((w) => gotSet.has(w)).length;
              const r = matches / Math.max(1, expWords.length);
              if (r >= bestRatio) {
                bestRatio = r;
                bestTranscript = alt;
              }
            }
            const pct = Math.round(bestRatio * 100);
            micPassed = bestRatio >= 0.65;
            micResultEl.innerHTML = `
              <div class="feedback ${micPassed ? 'feedback--ok' : 'feedback--no'}">
                🎙️ "${escapeHtml(bestTranscript)}" · <strong>${pct}%</strong>
              </div>`;
            if (micPassed) {
              maybeFinishStep(true);
            }
          } catch {
            micResultEl.innerHTML = `<div class="feedback feedback--no">${escapeHtml(t('practice.micFallbackNote'))}</div>`;
          } finally {
            micBtn.disabled = false;
            micBtn.textContent = t('practice.speakMic');
          }
        };
      }

      shadowBtn.onclick = () => {
        shadowConfirmed = true;
        shadowBtn.classList.add('btn--success');
        shadowBtn.disabled = true;
        if (discAnswered) {
          maybeFinishStep(true);
        }
      };

      discOptions.forEach((opt) => {
        const btn = el(`<button type="button" class="option" data-testid="pron-option">${escapeHtml(opt)}</button>`);
        btn.onclick = () => {
          if (discAnswered || stepDone) return;
          discAnswered = true;
          const isOk = opt === targetWord;
          if (isOk) {
            btn.classList.add('is-correct');
          } else {
            btn.classList.add('is-wrong');
            optsWrap.querySelectorAll('[data-testid="pron-option"]').forEach((b) => {
              if (b.textContent === targetWord) b.classList.add('is-correct');
            });
          }
          fbEl.innerHTML = `
            <div class="feedback ${isOk ? 'feedback--ok' : 'feedback--no'}">
              ${isOk ? '✅ ' + escapeHtml(t('common.correct')) : '❌ ' + escapeHtml(t('common.wrong')) + ': ' + escapeHtml(targetWord)}
            </div>`;
          maybeFinishStep(isOk || micPassed || shadowConfirmed && isOk);
        };
        optsWrap.appendChild(btn);
      });

      nextBtn.onclick = () => {
        idx += 1;
        stepDone = false;
        draw();
      };

      body.appendChild(card);
    }

    draw();
  }

  renderShell();
}

export async function renderReadingQuiz(reading, container, onUpdated) {
  cancelAllAudio();
  clear(container);

  const allReadings = await getAllReadings();
  let questions = Array.isArray(reading?.questions) && reading.questions.length > 0
    ? reading.questions.map((q) => ({
        q: q.q,
        options: Array.isArray(q.options) ? q.options : [],
        answer: q.answer
      }))
    : [];

  if (questions.length === 0) {
    const pool = await getDistractorPool(reading);
    const keySentences = pickKeySentences(reading, 5);
    for (const s of keySentences) {
      const gap = buildGapQuestion(s, pool);
      if (gap) {
        questions.push({
          q: gap.blanked,
          options: gap.options,
          answer: gap.answer,
          es: gap.es
        });
      }
    }
  }

  if (questions.length === 0) {
    container.appendChild(el(`<div class="card muted">${t('practice.quizEmpty')}</div>`));
    return;
  }

  let idx = 0;
  let correct = 0;
  let answered = false;

  function draw() {
    clear(container);
    if (idx >= questions.length) {
      const total = Math.max(1, questions.length);
      const res = recordPracticeResult(reading.id, 'comprehension', correct, total, allReadings);
      const completedAlready = !!getState().readingProgress?.[reading.id]?.completed;
      let completionRes = null;
      if (!completedAlready && res.pct >= 60) {
        completionRes = markReadingCompleted(reading.id, allReadings);
      }
      if (typeof onUpdated === 'function') onUpdated(completionRes || res);

      const doneCard = el(`
        <div class="card center pop-in">
          <div style="font-size:2.4rem">✅</div>
          <h2 class="h2" style="margin-top:8px">${t('practice.quizDone')}</h2>
          <p class="muted">${t('common.score')}: <strong>${correct} / ${total}</strong> (${res.pct}%) · +${res.xpEarned + (completionRes?.xpEarned || 0)} XP</p>
          <div class="row" style="justify-content:center;margin-top:14px">
            ${!completedAlready && res.pct < 60 ? `<button type="button" class="btn" id="quiz-mark-complete">${t('reader.markComplete')}</button>` : ''}
            <button type="button" class="btn btn--ghost" id="quiz-retry">${t('common.retry')}</button>
          </div>
        </div>`);

      const markBtn = doneCard.querySelector('#quiz-mark-complete');
      if (markBtn) {
        markBtn.onclick = () => {
          const cRes = markReadingCompleted(reading.id, allReadings);
          markBtn.disabled = true;
          markBtn.textContent = t('reader.completed');
          if (typeof onUpdated === 'function') onUpdated(cRes);
        };
      }
      doneCard.querySelector('#quiz-retry').onclick = () => {
        idx = 0;
        correct = 0;
        answered = false;
        draw();
      };
      container.appendChild(doneCard);
      return;
    }

    const q = questions[idx];
    const card = el(`
      <div class="card">
        <div class="row" style="justify-content:space-between;margin-bottom:10px">
          <span class="badge">${t('practice.quizTitle')}</span>
          <span class="badge">${idx + 1} / ${questions.length}</span>
        </div>
        <h3 style="margin:0 0 12px;line-height:1.45">${escapeHtml(q.q)}</h3>
        ${q.es ? `<p class="muted" style="margin:-4px 0 12px;font-size:0.9rem">${escapeHtml(q.es)}</p>` : ''}
        <div id="quiz-options"></div>
        <div id="quiz-fb"></div>
        <div class="row" style="justify-content:flex-end;margin-top:12px">
          <button type="button" class="btn" id="quiz-next" hidden>
            ${idx === questions.length - 1 ? t('common.finish') : t('common.next')}
          </button>
        </div>
      </div>`);

    const optsWrap = card.querySelector('#quiz-options');
    const fb = card.querySelector('#quiz-fb');
    const nextBtn = card.querySelector('#quiz-next');

    q.options.forEach((opt) => {
      const btn = el(`<button type="button" class="option">${escapeHtml(opt)}</button>`);
      btn.onclick = () => {
        if (answered) return;
        answered = true;
        const isOk = opt === q.answer;
        if (isOk) {
          correct += 1;
          btn.classList.add('is-correct');
        } else {
          btn.classList.add('is-wrong');
          optsWrap.querySelectorAll('.option').forEach((b) => {
            if (b.textContent === q.answer) b.classList.add('is-correct');
          });
        }
        fb.innerHTML = `<div class="feedback ${isOk ? 'feedback--ok' : 'feedback--no'}">${isOk ? '✅ ' + escapeHtml(t('common.correct')) : '❌ ' + escapeHtml(t('common.wrong'))}</div>`;
        nextBtn.hidden = false;
      };
      optsWrap.appendChild(btn);
    });

    nextBtn.onclick = () => {
      idx += 1;
      answered = false;
      draw();
    };

    container.appendChild(card);
  }

  draw();
}
