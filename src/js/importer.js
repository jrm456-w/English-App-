/* Custom English text importer (paste or .txt/.md upload) with CEFR readability estimation and size budgets. */
import { el, clear, toast, escapeHtml } from './ui.js';
import { t } from './i18n.js';
import { getState, update } from './store.js';
import { LEVELS } from './progression.js';
import { awardBadge, addXp } from './gamification.js';
import { navigate } from './router.js';

const MAX_SINGLE_CHARS = 25000;
const MAX_TOTAL_CHARS = 150000;
const MIN_NON_WS_CHARS = 20;

const ABBREV_PROTECT = /\b(Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|U\.S|U\.K)\./gi;
const ABBREV_PLACEHOLDER = '@@DOT@@';

function splitIntoParagraphs(rawText) {
  const blocks = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n+/)
    .map((b) => b.replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('en', { granularity: 'sentence' })
    : null;

  const paragraphs = [];
  for (const block of blocks) {
    let sentences = [];
    if (segmenter) {
      for (const seg of segmenter.segment(block)) {
        const s = seg.segment.trim();
        if (s) sentences.push({ en: s });
      }
    } else {
      const protectedText = block.replace(ABBREV_PROTECT, (m) => m.slice(0, -1) + ABBREV_PLACEHOLDER);
      sentences = protectedText
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.replaceAll(ABBREV_PLACEHOLDER, '.').trim())
        .filter(Boolean)
        .map((en) => ({ en }));
    }
    if (sentences.length > 0) paragraphs.push(sentences);
  }
  return paragraphs;
}

function estimateCefrLevel(text) {
  const clean = String(text || '').trim();
  if (!clean) return 'A2';
  const words = clean.match(/[a-zA-Z]+(?:'[a-zA-Z]+)?/g) || [];
  if (!words.length) return 'A2';
  const sentences = splitIntoParagraphs(clean).flat();
  const sentenceCount = Math.max(1, sentences.length);
  const avgWordsPerSentence = words.length / sentenceCount;
  const avgWordLen = words.reduce((acc, w) => acc + w.length, 0) / words.length;
  const longWordRatio = words.filter((w) => w.length >= 7).length / words.length;

  const score = avgWordsPerSentence * 0.45 + avgWordLen * 1.4 + longWordRatio * 18;
  if (score >= 19.5) return 'C1';
  if (score >= 16.0) return 'B2';
  if (score >= 13.0) return 'B1';
  if (score >= 10.2) return 'A2';
  return 'A1';
}

function customTextCharCount(customTexts = []) {
  let total = 0;
  for (const item of customTexts) {
    if (!item || !Array.isArray(item.paragraphs)) continue;
    for (const para of item.paragraphs) {
      if (!Array.isArray(para)) continue;
      for (const s of para) {
        total += (s?.en || '').length;
      }
    }
  }
  return total;
}

export function renderImporter(_params, view) {
  const targetView = view || document.getElementById('view');
  clear(targetView);

  const state = getState();
  let levelTouched = false;

  const root = el(`
    <div>
      <div class="topbar">
        <div>
          <h1 class="topbar__title">📝 ${escapeHtml(t('import.title'))}</h1>
          <div class="topbar__sub">${escapeHtml(t('import.subtitle'))}</div>
        </div>
        <button type="button" class="btn btn--ghost btn--small" id="import-back-btn">${escapeHtml(t('common.back'))}</button>
      </div>

      <form class="studio-card" id="import-form" novalidate>
        <div style="margin-bottom:14px">
          <label for="import-title" style="display:block;font-weight:700;margin-bottom:6px">${escapeHtml(t('import.labelTitle'))}</label>
          <input type="text" class="input" id="import-title" maxlength="120" placeholder="${escapeHtml(t('import.placeholderTitle'))}" required />
        </div>

        <div class="grid grid--2" style="margin-bottom:14px">
          <div>
            <label for="import-type" style="display:block;font-weight:700;margin-bottom:6px">${escapeHtml(t('import.labelType'))}</label>
            <select class="select" id="import-type" style="width:100%">
              <option value="article">${escapeHtml(t('library.typeArticle'))}</option>
              <option value="short_story">${escapeHtml(t('library.typeShort'))}</option>
              <option value="long_story">${escapeHtml(t('library.typeLong'))}</option>
            </select>
          </div>
          <div>
            <label for="import-level" style="display:block;font-weight:700;margin-bottom:6px">${escapeHtml(t('import.labelLevel'))}</label>
            <select class="select" id="import-level" style="width:100%">
              ${LEVELS.map((L) => `<option value="${L}" ${L === state.level ? 'selected' : ''}>${L}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="margin-bottom:14px">
          <label for="import-file" style="display:block;font-weight:700;margin-bottom:6px">${escapeHtml(t('import.labelFile'))}</label>
          <input type="file" id="import-file" accept=".txt,.md,text/plain,text/markdown" class="input" style="padding:9px" />
        </div>

        <div style="margin-bottom:10px">
          <label for="import-text" style="display:block;font-weight:700;margin-bottom:6px">${escapeHtml(t('import.labelText'))}</label>
          <textarea class="input" id="import-text" rows="10" placeholder="${escapeHtml(t('import.placeholderText'))}" style="resize:vertical;line-height:1.6"></textarea>
        </div>

        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:14px;font-size:var(--fs-xs)">
          <span class="muted" id="import-char-info">0 / ${MAX_SINGLE_CHARS.toLocaleString()} ${escapeHtml(t('import.charCount'))}</span>
          <span class="muted" id="import-estimate-info">${escapeHtml(t('import.autoEstimate'))} <strong id="import-estimate-val">${escapeHtml(state.level)}</strong></span>
        </div>

        <div id="import-error" class="feedback feedback--no" hidden role="alert"></div>

        <button type="submit" class="btn btn--block" id="import-submit">${escapeHtml(t('import.submit'))}</button>
      </form>
    </div>
  `);

  const titleEl = root.querySelector('#import-title');
  const typeEl = root.querySelector('#import-type');
  const levelEl = root.querySelector('#import-level');
  const fileEl = root.querySelector('#import-file');
  const textEl = root.querySelector('#import-text');
  const charInfo = root.querySelector('#import-char-info');
  const estimateVal = root.querySelector('#import-estimate-val');
  const errorBox = root.querySelector('#import-error');

  root.querySelector('#import-back-btn').onclick = () => navigate('/library');

  levelEl.onchange = () => {
    levelTouched = true;
  };

  function updateMetrics() {
    const raw = textEl.value || '';
    charInfo.textContent = `${raw.length.toLocaleString()} / ${MAX_SINGLE_CHARS.toLocaleString()} ${t('import.charCount')}`;
    const est = estimateCefrLevel(raw);
    estimateVal.textContent = est;
    if (!levelTouched && raw.replace(/\s+/g, '').length >= MIN_NON_WS_CHARS) {
      levelEl.value = est;
    }
  }

  textEl.oninput = () => {
    errorBox.hidden = true;
    updateMetrics();
  };

  fileEl.onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const content = await file.text();
      textEl.value = content;
      if (!titleEl.value.trim()) {
        titleEl.value = file.name.replace(/\.(txt|md)$/i, '').replace(/[_-]+/g, ' ').trim();
      }
      errorBox.hidden = true;
      updateMetrics();
    } catch {
      errorBox.textContent = t('import.errMin');
      errorBox.hidden = false;
    }
  };

  root.querySelector('#import-form').onsubmit = (e) => {
    e.preventDefault();
    errorBox.hidden = true;

    const title = titleEl.value.trim();
    const raw = textEl.value || '';
    const nonWs = raw.replace(/\s+/g, '');

    if (!title) {
      errorBox.textContent = t('import.errTitle');
      errorBox.hidden = false;
      titleEl.focus();
      return;
    }
    if (nonWs.length < MIN_NON_WS_CHARS) {
      errorBox.textContent = t('import.errMin');
      errorBox.hidden = false;
      textEl.focus();
      return;
    }
    if (raw.length > MAX_SINGLE_CHARS) {
      errorBox.textContent = t('import.errMaxSingle');
      errorBox.hidden = false;
      return;
    }

    const paragraphs = splitIntoParagraphs(raw);
    const sentenceCount = paragraphs.reduce((sum, p) => sum + p.length, 0);
    if (sentenceCount < 1) {
      errorBox.textContent = t('import.errMin');
      errorBox.hidden = false;
      return;
    }

    const existingBudget = customTextCharCount(getState().customTexts || []);
    if (existingBudget + raw.length > MAX_TOTAL_CHARS) {
      errorBox.textContent = t('import.errMaxTotal');
      errorBox.hidden = false;
      return;
    }

    const now = Date.now();
    const id = 'custom_' + now;
    const chosenType = ['article', 'short_story', 'long_story'].includes(typeEl.value) ? typeEl.value : 'article';
    const chosenLevel = LEVELS.includes(levelEl.value) ? levelEl.value : estimateCefrLevel(raw);

    const newItem = {
      id,
      title,
      type: chosenType,
      level: chosenLevel,
      paragraphs,
      minutes: Math.max(1, Math.round(sentenceCount / 4)),
      createdAt: now,
      updatedAt: now
    };

    update((st) => {
      st.customTexts = [newItem, ...(st.customTexts || [])];
    });

    awardBadge('first_import');
    addXp(5);
    toast(t('import.saved'));
    navigate(`/read/${encodeURIComponent(id)}`);
  };

  targetView.appendChild(root);
}
