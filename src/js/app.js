/* App bootstrap: theme, i18n, auth gate, clean reading routes, install prompt, service worker. */
import { getState, onStorageError } from './store.js';
import { applyTranslations, t } from './i18n.js';
import { route, setNotFound, startRouter, navigate } from './router.js';
import { renderHome } from './home.js';
import { renderLibrary } from './library.js';
import { renderProfile } from './profile.js';
import { renderPlacement } from './placement.js';
import { renderImporter } from './importer.js';
import { isOnline, onNetChange } from './net.js';
import { touchStreak, onBadge, badgeName } from './gamification.js';
import { cloudEnabled, waitForAuth, wasAuthorized, signIn, onUser, onAccessDenied, autoStart } from './cloud.js';
import { requireLogin } from './firebase-config.js';
import { el, toast, celebrate } from './ui.js';

/* ---- Theme ---- */
function applyTheme() {
  const th = getState().theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = th;
  const appNode = document.getElementById('app');
  if (appNode) appNode.dataset.theme = th;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', th === 'dark' ? '#0D0F14' : '#0F9D58');
}

/* ---- Lazy M3 views (reader & vocab) ---- */
async function loadAndRenderVocab(params, view) {
  try {
    const mod = await import('./vocab.js');
    await mod.renderVocab(params, view);
  } catch (err) {
    console.warn('Failed to load vocab view:', err);
    renderHome(params, view);
  }
}

async function loadAndRenderReader(params, view) {
  try {
    const mod = await import('./reader.js');
    await mod.renderReader(params, view);
  } catch (err) {
    console.warn('Failed to load reader view:', err);
    renderLibrary(params, view);
  }
}

/* ---- Clean Reading & Listening Routes ---- */
route('/home', (p, v) => requireOnboard(() => renderHome(p, v)));
route('/library', (p, v) => requireOnboard(() => renderLibrary(p, v)));
route('/vocab', (p, v) => requireOnboard(() => loadAndRenderVocab(p, v)));
route('/profile', (p, v) => requireOnboard(() => renderProfile(p, v)));
route('/quiz', (p, v) => renderPlacement(p, v));
route('/import', (p, v) => requireOnboard(() => renderImporter(p, v)));
route('/read/:id', (p, v) => requireOnboard(() => loadAndRenderReader(p, v)));

/* ---- Legacy Redirects ---- */
route('/stories', () => requireOnboard(() => navigate('/library')));
route('/story/:id', (p) => requireOnboard(() => navigate(`/read/${encodeURIComponent(p.id)}`)));
route('/notebook', () => requireOnboard(() => navigate('/vocab')));
route('/dictionary', () => requireOnboard(() => navigate('/vocab')));
route('/progress', (_p, v) => requireOnboard(() => renderProfile({ tab: 'progress' }, v)));
route('/settings', (_p, v) => renderProfile({ tab: 'settings' }, v));

setNotFound((v) => {
  if (!getState().onboarded) { navigate('/quiz'); return; }
  navigate('/home');
  if (location.hash === '#/home') renderHome({}, v);
});

function requireOnboard(fn) {
  if (!getState().onboarded) { navigate('/quiz'); return; }
  fn();
}

/* ---- Network status indicator ---- */
const netStatus = document.getElementById('net-status');
function refreshNet(online) {
  if (netStatus) netStatus.hidden = online;
}
refreshNet(isOnline());
onNetChange(refreshNet);

/* ---- Notifications (badges, storage quota, denied login) ---- */
onBadge((badge) => {
  celebrate();
  toast(`🏅 ${t('badge.unlocked')} ${badge.icon} ${badgeName(badge)}`, 3000);
});
onStorageError(() => toast(`⚠️ ${t('storage.quotaExceeded')}`, 4200));
onAccessDenied((email) => toast(`${t('auth.denied')}${email ? ' (' + email + ')' : ''}`, 4000));

/* ---- Install prompt (Add to Home Screen) ---- */
let deferredPrompt = null;
const banner = document.getElementById('install-banner');
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  if (banner && !localStorage.getItem('installDismissed')) banner.hidden = false;
});
const installBtn = document.getElementById('install-btn');
if (installBtn) {
  installBtn.onclick = async () => {
    if (banner) banner.hidden = true;
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
  };
}
const installDismiss = document.getElementById('install-dismiss');
if (installDismiss) {
  installDismiss.onclick = () => {
    if (banner) banner.hidden = true;
    localStorage.setItem('installDismissed', '1');
  };
}
window.addEventListener('appinstalled', () => {
  if (banner) banner.hidden = true;
  toast('✅ EngFlow');
});

/* ---- Login gate ---- */
const appEl = document.getElementById('app');
let appStarted = false;

function startApp() {
  if (appStarted) return;
  appStarted = true;
  if (appEl) appEl.classList.remove('app--gated');
  touchStreak();
  startRouter();
  if (!getState().onboarded && !location.hash) navigate('/quiz');
}

function renderLogin(mode) {
  if (appEl) appEl.classList.add('app--gated');
  const view = document.getElementById('view');
  const loading = mode === 'loading';
  view.innerHTML = '';
  const card = el(`
    <div class="login-screen">
      <div class="card center" style="max-width:380px;width:100%">
        <div class="brand__logo" style="margin:0 auto 16px;width:64px;height:64px;font-size:2rem">E</div>
        <h1 class="h1">EngFlow</h1>
        ${loading
          ? `<p class="muted">${t('gate.loading')}</p>`
          : `<p>${t('gate.title')}</p><p class="muted">${t('gate.subtitle')}</p>
             ${mode === 'offline' ? `<p class="feedback feedback--no">${t('gate.offlineFirst')}</p>` : ''}
             <button type="button" class="btn btn--block" id="gate-signin" style="margin-top:12px">${t('auth.signIn')}</button>
             ${mode === 'offline' ? `<button type="button" class="btn btn--ghost btn--block" id="gate-retry" style="margin-top:8px">${t('gate.retry')}</button>` : ''}`}
      </div>
    </div>`);
  view.appendChild(card);
  const signinBtn = card.querySelector('#gate-signin');
  if (signinBtn) {
    signinBtn.onclick = async () => {
      signinBtn.disabled = true;
      renderLogin('loading');
      const r = await signIn();
      if (!r.ok) {
        toast(t('auth.error'));
        renderLogin('login');
      }
    };
  }
  const retryBtn = card.querySelector('#gate-retry');
  if (retryBtn) retryBtn.onclick = () => location.reload();
}

async function passGate() {
  if (!cloudEnabled() || !requireLogin) {
    autoStart();
    return true;
  }

  renderLogin('loading');
  onUser((user) => {
    if (user) startApp();
  });

  const res = await waitForAuth();
  if (res.status === 'ok' && res.user) return true;
  if ((res.status === 'offline' || res.status === 'timeout') && wasAuthorized()) return true;
  renderLogin(res.status === 'offline' ? 'offline' : 'login');
  return false;
}

/* ---- Boot ---- */
async function boot() {
  applyTheme();
  applyTranslations();
  if (await passGate()) startApp();
}
boot();

/* ---- Service worker + auto-update ---- */
let swReg = null;
let waitingWorker = null;
let reloading = false;
let userRequestedUpdate = false;

function doReload() {
  if (reloading) return;
  reloading = true;
  location.reload();
}

function showUpdateBanner() {
  if (document.getElementById('update-banner')) return;
  const bar = el(`
    <div id="update-banner" class="install-banner">
      <span>${t('update.available')}</span>
      <button type="button" class="btn btn--small" id="update-btn">${t('update.button')}</button>
    </div>`);
  document.body.appendChild(bar);
  bar.querySelector('#update-btn').onclick = () => {
    userRequestedUpdate = true;
    const btn = bar.querySelector('#update-btn');
    btn.disabled = true;
    btn.textContent = '…';
    const w = waitingWorker || (swReg && swReg.waiting);
    if (w) w.postMessage('SKIP_WAITING');
    setTimeout(doReload, 1800);
  };
}

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController || userRequestedUpdate) doReload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      swReg = reg;
      if (reg.waiting && navigator.serviceWorker.controller) {
        waitingWorker = reg.waiting;
        showUpdateBanner();
      }
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            waitingWorker = nw;
            showUpdateBanner();
          }
        });
      });
      setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
      window.addEventListener('focus', () => reg.update().catch(() => {}));
    }).catch(() => {});
  });
}
