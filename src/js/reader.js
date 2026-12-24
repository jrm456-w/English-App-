/* Ergonomic Reader View with sticky audio bar, tokenized prose, non-obscuring word inspector,
   and integrated listening/pronunciation & comprehension modes. */
import { el, clear, toast, escapeHtml } from './ui.js';
import { t } from './i18n.js';
import { getState, update } from './store.js';
import { getReading, getAllReadings } from './data.js';
import { navigate } from './router.js';
import {
  normalizeWordToken,
  lookupWord,
  playWordAudio,
  saveWordToVocab,
  removeWordFromVocab,
  setWordMastery
} from './dictionaryService.js';
import {
  markReadingCompleted,
  recordReadingProgress,
  recommendedSpeedForLevel
} from './progression.js';
import { speak, speakThen, cancelAllAudio, currentRate } from './speech.js';
import { renderReadingPractice, renderReadingQuiz } from './readingPractice.js';

function typeLabel(type) {
  if (type === 'long_story') return t('library.typeLong');
  if (type === 'article') return t('library.typeArticle');
  if (type === 'custom') return t('library.typeCustom');
  return t('library.typeShort');
}

function tokenizeSentenceHtml(sentenceText) {
  const parts = String(sentenceText || '').split(/(\s+)/);
  return parts.map((chunk) => {
    if (!chunk || /^\s+$/.test(chunk)) return escapeHtml(chunk);
    const match = chunk.match(/^([^a-zA-Z0-9]*)(.+?)([^a-zA-Z0-9]*)$/);
    if (!match) return escapeHtml(chunk);
    const [, lead, core, trail] = match;
    const { clean } = normalizeWordToken(core);
    if (!clean) return escapeHtml(chunk);
    return `${escapeHtml(lead)}<button type="button" class="r-word" data-word="${escapeHtml(clean)}">${escapeHtml(core)}</button>${escapeHtml(trail)}`;
  }).join('');
}

function sourceBadgeLabel(source) {
  if (source === 'glossary') return t('inspector.sourceGlossary');
  if (source === 'local') return t('inspector.sourceLocal');
  if (source === 'cache') return t('inspector.sourceCache');
  if (source === 'online') return t('inspector.sourceOnline');
  return '';
}

export async function renderReader(params, view) {
  cancelAllAudio();
  clear(view);

  const reading = await getReading(params?.id);
  const allReadings = await getAllReadings();

  if (!reading) {
    view.appendChild(el(`
      <div class="card center" style="margin-top:24px">
        <div style="font-size:2.4rem">📖</div>
        <h1 class="h2">${escapeHtml(t('library.empty'))}</h1>
        <a href="#/library" class="btn">${t('reader.backLibrary')}</a>
      </div>`));
    return;
  }

  const sentences = reading.sentences || [];
  const totalSentences = Math.max(1, sentences.length);
  const savedProgress = getState().readingProgress?.[reading.id] || {};
  let activeSentenceIdx = Math.min(
    Math.max(0, Number(savedProgress.lastSentenceIdx) || 0),
    Math.max(0, sentences.length - 1)
  );
  let activeMode = 'read'; // 'read' | 'practice' | 'quiz'
  let isPlaying = false;
  let loopSentence = false;
  let playbackToken = 0;
  let cancelSpeakCb = null;
  let showTypoPanel = false;
  let selectedEntry = null;
  let selectedSentenceObj = null;
  let selectedWordBtn = null;
  let lookupSeq = 0;

  const stopPlayback = (resetHighlight = false) => {
    playbackToken += 1;
    isPlaying = false;
    cancelAllAudio();
    if (cancelSpeakCb) {
      try { cancelSpeakCb(); } catch {}
      cancelSpeakCb = null;
    }
    updateAudioControls();
    if (resetHighlight) {
      view.querySelectorAll('.reader-sentence.is-playing').forEach((n) => n.classList.remove('is-playing'));
    }
  };

  // Ensure playback halts cleanly when navigating away
  const onHashLeave = () => {
    if (!location.hash.startsWith(`#/read/`)) {
      stopPlayback(true);
      window.removeEventListener('hashchange', onHashLeave);
    }
  };
  window.addEventListener('hashchange', onHashLeave);

  const shell = el('<div class="reader-shell" data-testid="reader-view"></div>');
  view.appendChild(shell);

  const prefs = getState().readerPrefs || { fontSize: 'md', fontFamily: 'sans', speed: null, showTranslations: false };
  const isCompleted = !!getState().readingProgress?.[reading.id]?.completed;
  const displayTitle = reading.title || reading.title_es || 'Reading';

  // Top Bar
  const topbar = el(`
    <div class="reader-topbar">
      <div class="row" style="gap:8px;align-items:center">
        <button type="button" class="btn btn--ghost btn--small" id="reader-back-btn">${t('reader.backLibrary')}</button>
        <span class="badge pill">${escapeHtml(reading.level)}</span>
        <span class="badge">${escapeHtml(typeLabel(reading.source === 'custom' ? 'custom' : reading.type))}</span>
        <span class="badge">⏱ ${reading.minutes || 2} ${t('common.minutes')}</span>
      </div>
      <div class="row" style="gap:8px;align-items:center">
        <button type="button" class="btn btn--ghost btn--small" id="reader-typo-btn" aria-expanded="false">${t('reader.typography')}</button>
        <button type="button" class="btn btn--small ${isCompleted ? 'btn--success' : ''}" id="reader-complete-btn">
          ${isCompleted ? t('reader.completed') : t('reader.markComplete')}
        </button>
      </div>
    </div>`);

  topbar.querySelector('#reader-back-btn').onclick = () => {
    stopPlayback(true);
    navigate('/library');
  };

  const completeBtn = topbar.querySelector('#reader-complete-btn');
  completeBtn.onclick = () => {
    const res = markReadingCompleted(reading.id, allReadings);
    completeBtn.classList.add('btn--success');
    completeBtn.textContent = t('reader.completed');
    if (res.xpEarned > 0) {
      toast(`✅ +${res.xpEarned} XP`);
    } else {
      toast(t('reader.completed'));
    }
  };

  // Typography Controls Popover
  const typoPanel = el(`
    <div class="studio-card reader-typo-panel" id="reader-typo-panel" hidden>
      <div class="row" style="justify-content:space-between;gap:12px">
        <div>
          <div class="muted" style="font-size:0.78rem;font-weight:700;margin-bottom:6px">${t('reader.fontSize')}</div>
          <div class="row" style="gap:6px" id="typo-sizes"></div>
        </div>
        <div>
          <div class="muted" style="font-size:0.78rem;font-weight:700;margin-bottom:6px">${t('reader.fontFamily')}</div>
          <div class="row" style="gap:6px" id="typo-fonts"></div>
        </div>
      </div>
      <div class="setting-row" style="margin-top:12px;padding-bottom:0">
        <span>${t('reader.showTranslations')}</span>
        <label class="switch">
          <input type="checkbox" id="typo-trans-toggle" ${prefs.showTranslations ? 'checked' : ''}>
          <span class="switch__slider"></span>
        </label>
      </div>
    </div>`);

  const sizesWrap = typoPanel.querySelector('#typo-sizes');
  ['sm', 'md', 'lg', 'xl'].forEach((sz) => {
    const btn = el(`<button type="button" class="level-chip ${(prefs.fontSize || 'md') === sz ? 'is-active' : ''}" data-size="${sz}">${sz.toUpperCase()}</button>`);
    btn.onclick = () => {
      update((st) => { st.readerPrefs.fontSize = sz; });
      sizesWrap.querySelectorAll('.level-chip').forEach((b) => b.classList.toggle('is-active', b.dataset.size === sz));
      applyProseTypography();
    };
    sizesWrap.appendChild(btn);
  });

  const fontsWrap = typoPanel.querySelector('#typo-fonts');
  [
    { id: 'sans', label: t('reader.sans') },
    { id: 'serif', label: t('reader.serif') }
  ].forEach((f) => {
    const btn = el(`<button type="button" class="level-chip ${(prefs.fontFamily || 'sans') === f.id ? 'is-active' : ''}" data-font="${f.id}">${escapeHtml(f.label)}</button>`);
    btn.onclick = () => {
      update((st) => { st.readerPrefs.fontFamily = f.id; });
      fontsWrap.querySelectorAll('.level-chip').forEach((b) => b.classList.toggle('is-active', b.dataset.font === f.id));
      applyProseTypography();
    };
    fontsWrap.appendChild(btn);
  });

  typoPanel.querySelector('#typo-trans-toggle').onchange = (e) => {
    const show = e.target.checked;
    update((st) => { st.readerPrefs.showTranslations = show; });
    renderProseSentences();
  };

  const typoBtn = topbar.querySelector('#reader-typo-btn');
  typoBtn.onclick = () => {
    showTypoPanel = !showTypoPanel;
    typoPanel.hidden = !showTypoPanel;
    typoBtn.setAttribute('aria-expanded', String(showTypoPanel));
  };

  // Title Header
  const header = el(`
    <div class="reader-header">
      <h1 class="reader-title">${escapeHtml(reading.emoji || '📖')} ${escapeHtml(displayTitle)}</h1>
      ${reading.title_es && reading.title_es !== displayTitle ? `<div class="muted" style="font-size:0.95rem">${escapeHtml(reading.title_es)}</div>` : ''}
    </div>`);

  // Mode Tabs
  const modeTabs = el(`
    <div class="seg-tabs reader-mode-tabs" role="tablist">
      <button type="button" class="seg-tab is-active" data-testid="reader-mode-read" role="tab" aria-selected="true">${t('reader.modeRead')}</button>
      <button type="button" class="seg-tab" data-testid="reader-mode-practice" role="tab" aria-selected="false">${t('reader.modePractice')}</button>
      <button type="button" class="seg-tab" data-testid="reader-mode-quiz" role="tab" aria-selected="false">${t('reader.modeQuiz')}</button>
    </div>`);

  // Sticky Audio Bar
  const curSpeedPref = getState().readerPrefs?.speed;
  const autoSpeed = recommendedSpeedForLevel(reading.level);
  const audioBar = el(`
    <div class="reader-audio-bar" data-testid="reader-audio-bar">
      <div class="reader-audio-bar__controls">
        <button type="button" class="btn btn--small" id="reader-play">${t('reader.play')}</button>
        <button type="button" class="btn btn--ghost btn--small" id="reader-prev" aria-label="${escapeHtml(t('common.prev'))}">⏮</button>
        <button type="button" class="btn btn--ghost btn--small" id="reader-next" aria-label="${escapeHtml(t('common.next'))}">⏭</button>
        <button type="button" class="btn btn--ghost btn--small btn--loop" id="reader-loop" aria-pressed="false" title="${escapeHtml(t('reader.loop'))}" aria-label="${escapeHtml(t('reader.loop'))}">🔁</button>
        <button type="button" class="btn btn--ghost btn--small" id="reader-stop" aria-label="${escapeHtml(t('reader.stop'))}">⏹️</button>
      </div>
      <div class="reader-audio-bar__meta">
        <select class="select reader-speed-select" id="reader-speed" aria-label="Speed">
          <option value="auto" ${curSpeedPref == null ? 'selected' : ''}>${escapeHtml(t('reader.speedAuto'))} (${autoSpeed}x)</option>
          <option value="0.75" ${curSpeedPref === 0.75 ? 'selected' : ''}>0.75x</option>
          <option value="0.9" ${curSpeedPref === 0.9 ? 'selected' : ''}>0.9x</option>
          <option value="1" ${curSpeedPref === 1 ? 'selected' : ''}>1.0x</option>
          <option value="1.15" ${curSpeedPref === 1.15 ? 'selected' : ''}>1.15x</option>
        </select>
        <span class="badge" id="reader-counter">${sentences.length ? `${activeSentenceIdx + 1} / ${sentences.length}` : '0 / 0'}</span>
      </div>
    </div>`);

  // Mode containers
  const readContainer = el('<div id="reader-read-container"></div>');
  const practiceContainer = el('<div id="reader-practice-container" hidden></div>');
  const quizContainer = el('<div id="reader-quiz-container" hidden></div>');

  // Reader 2-column layout (prose + non-obscuring inspector)
  const layout = el('<div class="reader-layout"></div>');
  const mainCol = el('<div class="reader-main-col"></div>');
  const proseEl = el(`<article class="studio-card reader-prose" data-testid="reader-prose"></article>`);
  const inspectorRail = el('<aside class="reader-inspector-col"></aside>');
  const inspectorEmptyHint = el(`
    <div class="studio-card reader-inspector-hint muted">
      <div style="font-size:1.4rem;margin-bottom:6px">🔍</div>
      <div style="font-weight:700;color:var(--c-text);margin-bottom:4px">${t('inspector.title')}</div>
      <div style="font-size:0.86rem;line-height:1.45">${t('reader.tapHint')}</div>
    </div>`);

  const inspectorEl = el(`
    <div class="studio-card word-inspector" data-testid="word-inspector" hidden>
      <div class="word-inspector__head">
        <div style="min-width:0">
          <div class="row" style="gap:6px;align-items:baseline">
            <h2 class="word-inspector__word" id="wi-word"></h2>
            <span class="badge" id="wi-source" hidden></span>
          </div>
          <div class="word-inspector__ipa muted" id="wi-ipa"></div>
        </div>
        <button type="button" class="btn btn--ghost btn--small" id="wi-close" aria-label="${escapeHtml(t('common.close'))}">✕</button>
      </div>
      <div class="word-inspector__meaning" id="wi-meaning"></div>
      <div class="row word-inspector__audio" style="gap:8px;margin-top:10px">
        <button type="button" class="btn btn--small" id="wi-play">${t('inspector.listen')}</button>
        <button type="button" class="btn btn--ghost btn--small" id="wi-play-slow">${t('inspector.listenSlow')}</button>
        <button type="button" class="btn btn--ghost btn--small" id="wi-sentence-play" hidden>🔊</button>
      </div>
      <div class="word-inspector__actions" style="margin-top:12px">
        <button type="button" class="btn btn--small btn--block" id="wi-save-btn">${t('inspector.save')}</button>
        <div class="row" style="justify-content:space-between;align-items:center;margin-top:8px">
          <label for="wi-mastery-select" class="muted" style="font-size:0.82rem;font-weight:700">${t('inspector.mastery')}</label>
          <select class="select" id="wi-mastery-select">
            <option value="new">${t('inspector.masteryNew')}</option>
            <option value="learning">${t('inspector.masteryLearning')}</option>
            <option value="mastered">${t('inspector.masteryMastered')}</option>
          </select>
        </div>
      </div>
    </div>`);

  inspectorRail.appendChild(inspectorEmptyHint);
  inspectorRail.appendChild(inspectorEl);

  // Pre-Reading Vocabulary Warm-Up (collapsible)
  let warmupEl = null;
  if (Array.isArray(reading.glossary) && reading.glossary.length > 0) {
    warmupEl = el(`
      <details class="studio-card reader-warmup">
        <summary class="reader-warmup__summary">
          <span>🗝️ ${escapeHtml(t('reader.warmupTitle'))}</span>
          <span class="badge">${Math.min(8, reading.glossary.length)}</span>
        </summary>
        <div class="warmup-grid" id="warmup-grid"></div>
      </details>`);
    mainCol.appendChild(warmupEl);
  }

  mainCol.appendChild(proseEl);
  layout.appendChild(mainCol);
  layout.appendChild(inspectorRail);
  readContainer.appendChild(layout);

  shell.appendChild(topbar);
  shell.appendChild(typoPanel);
  shell.appendChild(header);
  shell.appendChild(modeTabs);
  shell.appendChild(audioBar);
  shell.appendChild(readContainer);
  shell.appendChild(practiceContainer);
  shell.appendChild(quizContainer);

  function applyProseTypography() {
    const p = getState().readerPrefs || {};
    proseEl.classList.remove('fs-sm', 'fs-md', 'fs-lg', 'fs-xl', 'font-sans', 'font-serif');
    proseEl.classList.add(`fs-${p.fontSize || 'md'}`);
    proseEl.classList.add(p.fontFamily === 'serif' ? 'font-serif' : 'font-sans');
  }

  function updateAudioControls() {
    const playBtn = audioBar.querySelector('#reader-play');
    const prevBtn = audioBar.querySelector('#reader-prev');
    const nextBtn = audioBar.querySelector('#reader-next');
    const counter = audioBar.querySelector('#reader-counter');

    playBtn.textContent = isPlaying ? t('reader.pause') : t('reader.play');
    playBtn.disabled = sentences.length === 0;
    prevBtn.disabled = sentences.length === 0 || activeSentenceIdx <= 0;
    nextBtn.disabled = sentences.length === 0 || activeSentenceIdx >= sentences.length - 1;
    counter.textContent = sentences.length ? `${activeSentenceIdx + 1} / ${sentences.length}` : '0 / 0';
  }

  function highlightActiveSentence(scrollIntoView = false) {
    proseEl.querySelectorAll('.reader-sentence').forEach((span) => {
      const idx = Number(span.dataset.sidx);
      const isActive = isPlaying && idx === activeSentenceIdx;
      span.classList.toggle('is-playing', isActive);
      if (isActive && scrollIntoView) {
        span.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }

  function effectiveSpeed() {
    const s = getState();
    if (s.slowAudio) return 0.7;
    if (s.readerPrefs && typeof s.readerPrefs.speed === 'number' && s.readerPrefs.speed > 0) {
      return s.readerPrefs.speed;
    }
    return recommendedSpeedForLevel(reading.level);
  }

  function playFrom(idx) {
    if (sentences.length === 0) return;
    const bounded = Math.max(0, Math.min(sentences.length - 1, idx));
    playbackToken += 1;
    const myToken = playbackToken;
    cancelAllAudio();
    if (cancelSpeakCb) {
      try { cancelSpeakCb(); } catch {}
      cancelSpeakCb = null;
    }
    activeSentenceIdx = bounded;
    isPlaying = true;

    const currentProgress = getState().readingProgress?.[reading.id] || {};
    recordReadingProgress(reading.id, {
      lastSentenceIdx: bounded,
      listenedCount: (currentProgress.listenedCount || 0) + (bounded === 0 ? 1 : 0)
    });

    updateAudioControls();
    highlightActiveSentence(true);

    const sObj = sentences[bounded];
    cancelSpeakCb = speakThen(
      sObj.en,
      () => {
        if (myToken !== playbackToken || !isPlaying || !shell.isConnected) return;
        if (loopSentence) {
          playFrom(bounded);
        } else if (bounded + 1 < sentences.length) {
          playFrom(bounded + 1);
        } else {
          isPlaying = false;
          cancelSpeakCb = null;
          recordReadingProgress(reading.id, {
            lastSentenceIdx: bounded,
            listenedCount: (getState().readingProgress?.[reading.id]?.listenedCount || 0) + 1
          });
          updateAudioControls();
          highlightActiveSentence(false);
        }
      },
      { rate: effectiveSpeed() }
    );
  }

  audioBar.querySelector('#reader-play').onclick = () => {
    if (sentences.length === 0) return;
    if (isPlaying) {
      stopPlayback(false);
    } else {
      playFrom(activeSentenceIdx);
    }
  };

  audioBar.querySelector('#reader-prev').onclick = () => {
    if (activeSentenceIdx <= 0) return;
    activeSentenceIdx -= 1;
    updateAudioControls();
    if (isPlaying) playFrom(activeSentenceIdx);
  };

  audioBar.querySelector('#reader-next').onclick = () => {
    if (activeSentenceIdx >= sentences.length - 1) return;
    activeSentenceIdx += 1;
    updateAudioControls();
    if (isPlaying) playFrom(activeSentenceIdx);
  };

  const loopBtn = audioBar.querySelector('#reader-loop');
  loopBtn.onclick = () => {
    loopSentence = !loopSentence;
    loopBtn.classList.toggle('is-active', loopSentence);
    loopBtn.setAttribute('aria-pressed', String(loopSentence));
    toast(loopSentence ? `🔁 ${t('reader.loop')}` : t('reader.stop'));
  };

  audioBar.querySelector('#reader-stop').onclick = () => {
    activeSentenceIdx = 0;
    stopPlayback(true);
  };

  audioBar.querySelector('#reader-speed').onchange = (e) => {
    const val = e.target.value;
    const speedVal = val === 'auto' ? null : Number(val);
    update((st) => {
      st.readerPrefs = st.readerPrefs || {};
      st.readerPrefs.speed = Number.isFinite(speedVal) ? speedVal : null;
    });
    if (isPlaying) {
      // Restart current active sentence cleanly at new speed
      playFrom(activeSentenceIdx);
    }
  };

  function closeInspector() {
    inspectorEl.hidden = true;
    inspectorEmptyHint.hidden = false;
    proseEl.classList.remove('is-inspector-open');
    if (selectedWordBtn) {
      selectedWordBtn.classList.remove('is-selected');
      selectedWordBtn = null;
    }
  }

  function refreshInspectorSaveUI(cleanWord) {
    const saved = getState().savedVocab?.[cleanWord];
    const saveBtn = inspectorEl.querySelector('#wi-save-btn');
    const masterySel = inspectorEl.querySelector('#wi-mastery-select');
    if (saved) {
      saveBtn.textContent = `${t('inspector.saved')} · ${t('inspector.remove')}`;
      saveBtn.classList.add('btn--ghost');
      masterySel.value = saved.mastery || 'new';
    } else {
      saveBtn.textContent = t('inspector.save');
      saveBtn.classList.remove('btn--ghost');
      masterySel.value = 'new';
    }
  }

  async function openWordInspector(rawWord, btnEl, sentenceObj) {
    const { clean } = normalizeWordToken(rawWord);
    if (!clean) return;

    if (selectedWordBtn) selectedWordBtn.classList.remove('is-selected');
    selectedWordBtn = btnEl || null;
    if (selectedWordBtn) selectedWordBtn.classList.add('is-selected');

    selectedSentenceObj = sentenceObj || null;
    inspectorEl.hidden = false;
    inspectorEmptyHint.hidden = true;
    proseEl.classList.add('is-inspector-open');

    const wiWord = inspectorEl.querySelector('#wi-word');
    const wiSource = inspectorEl.querySelector('#wi-source');
    const wiIpa = inspectorEl.querySelector('#wi-ipa');
    const wiMeaning = inspectorEl.querySelector('#wi-meaning');
    const wiSentenceBtn = inspectorEl.querySelector('#wi-sentence-play');

    wiWord.textContent = clean;
    wiSource.hidden = true;
    wiIpa.textContent = '…';
    wiMeaning.textContent = '';
    wiSentenceBtn.hidden = !(sentenceObj && sentenceObj.en);
    refreshInspectorSaveUI(clean);

    // Ensure tapped word stays visible above mobile bottom sheet
    if (btnEl && typeof btnEl.scrollIntoView === 'function') {
      requestAnimationFrame(() => {
        btnEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    }

    const myLookup = ++lookupSeq;
    const entry = await lookupWord(clean, {
      glossary: reading.glossary || [],
      contextSentence: sentenceObj?.en || ''
    });
    if (myLookup !== lookupSeq) return;

    selectedEntry = entry;
    wiWord.textContent = entry.word || clean;
    const srcLabel = sourceBadgeLabel(entry.source);
    if (srcLabel) {
      wiSource.textContent = srcLabel;
      wiSource.hidden = false;
    }
    wiIpa.textContent = entry.ipa || '';

    const meaningParts = [];
    if (entry.pos) {
      meaningParts.push(`<span class="badge" style="margin-right:6px">${escapeHtml(entry.pos)}</span>`);
    }
    if (entry.es) {
      meaningParts.push(`<strong class="wi-es">${escapeHtml(entry.es)}</strong>`);
    } else {
      meaningParts.push(`<span class="muted">${escapeHtml(t('inspector.noMeaningOffline'))}</span>`);
    }
    if (entry.defEn) {
      meaningParts.push(`<div class="muted" style="margin-top:4px;font-size:0.86rem">${escapeHtml(entry.defEn)}</div>`);
    }
    if (sentenceObj?.es) {
      meaningParts.push(`<div class="muted" style="margin-top:6px;font-size:0.84rem;font-style:italic">“${escapeHtml(sentenceObj.es)}”</div>`);
    }
    wiMeaning.innerHTML = meaningParts.join('');
    refreshInspectorSaveUI(entry.word || clean);
  }

  inspectorEl.querySelector('#wi-close').onclick = closeInspector;

  inspectorEl.querySelector('#wi-play').onclick = () => {
    if (!selectedEntry && !inspectorEl.querySelector('#wi-word').textContent) return;
    if (isPlaying) stopPlayback(false);
    playWordAudio(selectedEntry || inspectorEl.querySelector('#wi-word').textContent);
  };

  inspectorEl.querySelector('#wi-play-slow').onclick = () => {
    if (!selectedEntry && !inspectorEl.querySelector('#wi-word').textContent) return;
    if (isPlaying) stopPlayback(false);
    playWordAudio(selectedEntry || inspectorEl.querySelector('#wi-word').textContent, { slow: true });
  };

  inspectorEl.querySelector('#wi-sentence-play').onclick = () => {
    if (!selectedSentenceObj?.en) return;
    if (isPlaying) stopPlayback(false);
    speak(selectedSentenceObj.en, { rate: currentRate() });
  };

  inspectorEl.querySelector('#wi-save-btn').onclick = () => {
    const word = selectedEntry?.word || inspectorEl.querySelector('#wi-word').textContent;
    if (!word) return;
    const isSaved = !!getState().savedVocab?.[word];
    if (isSaved) {
      removeWordFromVocab(word);
    } else {
      saveWordToVocab(selectedEntry || { word }, {
        id: reading.id,
        title: displayTitle,
        level: reading.level,
        contextEn: selectedSentenceObj?.en || '',
        contextEs: selectedSentenceObj?.es || ''
      });
      toast(`${t('inspector.saved')}: ${word}`);
    }
    refreshInspectorSaveUI(word);
    refreshWordHighlights();
    renderWarmup();
  };

  inspectorEl.querySelector('#wi-mastery-select').onchange = (e) => {
    const word = selectedEntry?.word || inspectorEl.querySelector('#wi-word').textContent;
    if (!word) return;
    if (!getState().savedVocab?.[word]) {
      saveWordToVocab(selectedEntry || { word }, {
        id: reading.id,
        title: displayTitle,
        level: reading.level,
        contextEn: selectedSentenceObj?.en || '',
        contextEs: selectedSentenceObj?.es || ''
      });
    }
    setWordMastery(word, e.target.value);
    refreshInspectorSaveUI(word);
    refreshWordHighlights();
    renderWarmup();
  };

  function refreshWordHighlights() {
    const saved = getState().savedVocab || {};
    proseEl.querySelectorAll('.r-word').forEach((btn) => {
      btn.classList.remove('r-word--new', 'r-word--learning', 'r-word--mastered');
      const key = btn.dataset.word;
      const entry = key ? saved[key] : null;
      if (entry) {
        const m = entry.mastery || 'new';
        btn.classList.add(`r-word--${m}`);
      }
    });
  }

  function renderWarmup() {
    if (!warmupEl) return;
    const grid = warmupEl.querySelector('#warmup-grid');
    if (!grid) return;
    clear(grid);
    const saved = getState().savedVocab || {};
    reading.glossary.slice(0, 8).forEach((g) => {
      const { clean } = normalizeWordToken(g.en);
      const isSaved = !!(clean && saved[clean]);
      const item = el(`
        <div class="warmup-item">
          <div style="flex:1;min-width:0">
            <div class="row" style="gap:6px;align-items:baseline">
              <strong>${escapeHtml(g.en)}</strong>
              ${g.ipa ? `<span class="muted" style="font-size:0.78rem">${escapeHtml(g.ipa)}</span>` : ''}
            </div>
            ${g.es ? `<div class="muted" style="font-size:0.84rem">${escapeHtml(g.es)}</div>` : ''}
          </div>
          <div class="row" style="gap:6px;flex-shrink:0">
            <button type="button" class="btn btn--ghost btn--small" data-act="say" aria-label="${escapeHtml(t('common.listen'))}">🔊</button>
            <button type="button" class="btn btn--small ${isSaved ? 'btn--ghost' : ''}" data-act="save">${isSaved ? '✓' : '+'}</button>
          </div>
        </div>`);
      item.querySelector('[data-act="say"]').onclick = () => playWordAudio({ word: clean || g.en });
      item.querySelector('[data-act="save"]').onclick = () => {
        if (!clean) return;
        if (getState().savedVocab?.[clean]) {
          removeWordFromVocab(clean);
        } else {
          const hitSent = sentences.find((s) => s.en && s.en.toLowerCase().includes(clean));
          saveWordToVocab({ word: clean, ipa: g.ipa || '', es: g.es || '' }, {
            id: reading.id,
            title: displayTitle,
            level: reading.level,
            contextEn: hitSent?.en || '',
            contextEs: hitSent?.es || ''
          });
          toast(`${t('inspector.saved')}: ${clean}`);
        }
        refreshWordHighlights();
        renderWarmup();
        if (selectedEntry?.word === clean) refreshInspectorSaveUI(clean);
      };
      grid.appendChild(item);
    });
  }

  function renderProseSentences() {
    clear(proseEl);
    const showTrans = !!getState().readerPrefs?.showTranslations;
    const paragraphs = Array.isArray(reading.paragraphs) && reading.paragraphs.length > 0
      ? reading.paragraphs
      : [sentences];

    if (sentences.length === 0) {
      proseEl.appendChild(el(`<p class="muted">${t('library.empty')}</p>`));
      return;
    }

    let globalIdx = 0;
    paragraphs.forEach((para) => {
      if (!Array.isArray(para) || para.length === 0) return;
      const pEl = el('<p class="reader-para"></p>');
      para.forEach((sObj, localIdx) => {
        const idx = globalIdx++;
        const span = el(`<span class="reader-sentence" data-sidx="${idx}">${tokenizeSentenceHtml(sObj.en)}</span>`);
        span.querySelectorAll('.r-word').forEach((wBtn) => {
          wBtn.onclick = () => openWordInspector(wBtn.dataset.word, wBtn, sObj);
        });
        pEl.appendChild(span);
        if (showTrans && sObj.es) {
          pEl.appendChild(el(`<span class="reader-sentence-es muted">${escapeHtml(sObj.es)}</span>`));
        } else if (localIdx < para.length - 1) {
          pEl.appendChild(document.createTextNode(' '));
        }
      });
      proseEl.appendChild(pEl);
    });

    if (Array.isArray(reading.glossary) && reading.glossary.length > 0) {
      const glossWrap = el(`
        <div class="reader-glossary">
          <div class="section-label" style="margin-top:0">${t('reader.glossaryTitle')}</div>
          <div class="chips" id="reader-glossary-chips"></div>
        </div>`);
      const chipsEl = glossWrap.querySelector('#reader-glossary-chips');
      reading.glossary.forEach((g) => {
        const chip = el(`<button type="button" class="chip">${escapeHtml(g.en)}${g.es ? ` · <span class="muted">${escapeHtml(g.es)}</span>` : ''}</button>`);
        chip.onclick = () => openWordInspector(g.en, null, null);
        chipsEl.appendChild(chip);
      });
      proseEl.appendChild(glossWrap);
    }

    highlightActiveSentence(false);
    refreshWordHighlights();
    renderWarmup();
  }

  function refreshCompletionButton() {
    const done = !!getState().readingProgress?.[reading.id]?.completed;
    completeBtn.classList.toggle('btn--success', done);
    completeBtn.textContent = done ? t('reader.completed') : t('reader.markComplete');
  }

  function switchMode(mode) {
    activeMode = mode;
    stopPlayback(true);
    if (mode !== 'read') closeInspector();

    const rBtn = modeTabs.querySelector('[data-testid="reader-mode-read"]');
    const pBtn = modeTabs.querySelector('[data-testid="reader-mode-practice"]');
    const qBtn = modeTabs.querySelector('[data-testid="reader-mode-quiz"]');

    rBtn.classList.toggle('is-active', mode === 'read');
    pBtn.classList.toggle('is-active', mode === 'practice');
    qBtn.classList.toggle('is-active', mode === 'quiz');
    rBtn.setAttribute('aria-selected', String(mode === 'read'));
    pBtn.setAttribute('aria-selected', String(mode === 'practice'));
    qBtn.setAttribute('aria-selected', String(mode === 'quiz'));

    audioBar.hidden = mode !== 'read';
    readContainer.hidden = mode !== 'read';
    practiceContainer.hidden = mode !== 'practice';
    quizContainer.hidden = mode !== 'quiz';

    if (mode === 'practice') {
      renderReadingPractice(reading, practiceContainer, () => refreshCompletionButton());
    } else if (mode === 'quiz') {
      renderReadingQuiz(reading, quizContainer, () => refreshCompletionButton());
    }
  }

  modeTabs.querySelector('[data-testid="reader-mode-read"]').onclick = () => switchMode('read');
  modeTabs.querySelector('[data-testid="reader-mode-practice"]').onclick = () => switchMode('practice');
  modeTabs.querySelector('[data-testid="reader-mode-quiz"]').onclick = () => switchMode('quiz');

  applyProseTypography();
  renderProseSentences();
  updateAudioControls();
}
